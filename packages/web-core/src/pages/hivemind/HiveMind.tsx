import { useRef, useState, useEffect, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BrainIcon,
  ArrowClockwiseIcon,
  SquaresFourIcon,
  TrayIcon,
  BooksIcon,
  FlaskIcon,
  ClockCounterClockwiseIcon,
  GearSixIcon,
  ArrowRightIcon,
  ShieldCheckIcon,
  QuestionIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  hiveQuery,
  request,
  performanceBy,
  type Proposal,
  type Snapshot,
} from './model';
import {
  areas,
  areaFor,
  projectView,
  changesOn,
  type Page,
  type Area,
} from './navigation';
import { useMind } from './useMind';
import { Editor, Review, SourceSkill, Evidence, QuickTest } from './Changes';
import { FullAuto } from './FullAuto';
import { Replay } from './Replay';
import './hivemind.css';

const icons = {
  Overview: SquaresFourIcon,
  Inbox: TrayIcon,
  Library: BooksIcon,
  Tests: FlaskIcon,
  History: ClockCounterClockwiseIcon,
  Automation: GearSixIcon,
};
const initialScope = 'hivemind:lastProject';
function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const tr = useMind();
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="hm-row">
        <h2>{title}</h2>
        <button aria-label={tr('Close')} onClick={close}>
          <XIcon size={17} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
function Scores({
  runs,
  field,
}: {
  runs: Snapshot['runs'];
  field: 'check' | 'executor';
}) {
  const tr = useMind();
  const scores = performanceBy(runs, field);
  return (
    <section className="hm-card hm-stack">
      <h2>
        {tr('Latest verified result per card ·')}{' '}
        {tr(field === 'check' ? 'test command' : 'Agent')}
      </h2>
      {scores.map((s) => (
        <div className="hm-score" key={s.name}>
          <strong>{s.name}</strong>
          <progress max={s.total} value={s.passed} aria-label={s.name} />
          <span>
            {s.passed}/{s.total} {tr('passed')} ·{' '}
            {Math.round((s.passed / s.total) * 100)}%
          </span>
        </div>
      ))}
      {!scores.length && <p>{tr('No verified results yet.')}</p>}
    </section>
  );
}
export function HiveMind() {
  const tr = useMind();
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
  const [page, setPage] = useState<Page>('Overview');
  const [scopeId, setScopeId] = useState(
    () => localStorage.getItem(initialScope) ?? ''
  );
  const [selected, select] = useState('');
  const [filter, setFilter] = useState('');
  const [dialog, setDialog] = useState<'editor' | 'guide' | null>(null);
  const [step, setStep] = useState(1);
  const [testId, setTest] = useState('');
  const [notice, setNotice] = useState('');
  const [automatic, setAutomatic] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  const area = areaFor(page);
  function go(target: Page, id = '') {
    setPage(target in areas ? (areas[target as Area][0] ?? target) : target);
    select(id);
    setFilter('');
    setTest('');
    setNotice('');
    if (canvas.current) canvas.current.scrollTop = 0;
  }
  function choose(value: string) {
    localStorage.setItem(initialScope, value);
    setScopeId(value);
    setNotice('');
    mutation.reset();
    setFilter('');
    select('');
    setTest('');
    setAutomatic(false);
  }
  const mutation = useMutation({
    mutationFn: (body: object) => request<boolean>(body),
    onSuccess: async (_, body) => {
      await client.invalidateQueries({ queryKey: hiveQuery.queryKey });
      if ('action' in body) {
        if (body.action === 'propose') {
          setDialog(null);
          go('Inbox');
        }
        if (body.action === 'learning' && dialog === 'guide') {
          setStep(3);
        }
        if (body.action === 'replay') {
          setTest('');
        }
        setNotice(body.action === 'replay' ? 'Replay complete' : 'Saved');
      }
    },
  });
  const send = mutation.mutate;
  const busy = mutation.isPending;
  const data = query.data;
  if (!data)
    return (
      <div className="p-double">
        {query.error ? tr.error(query.error.message) : tr('Loading HiveMind…')}{' '}
        {query.error && (
          <button onClick={() => void query.refetch()}>{tr('Retry')}</button>
        )}
      </div>
    );
  const scope =
    scopeId === 'global' || data.projects.some((p) => p.id === scopeId)
      ? scopeId
      : '';
  const {
    changes,
    activities,
    pending,
    evaluating,
    notes,
    runs,
    project,
    auto,
    skills,
  } = projectView(data, scope);
  const projectName = (id: string) =>
    data.projects.find((p) => p.id === id)?.name ?? id;
  const title = (c: Proposal) =>
    c.kind === 'prompt'
      ? tr('Captain prompt')
      : (data.repos.find((r) => r.id === c.target)?.name ?? c.target);
  const matches = (...fields: string[]) =>
    fields.join(' ').toLowerCase().includes(filter.trim().toLowerCase());
  const filteredRuns = runs.filter((r) =>
    matches(r.card, r.executor, r.check, tr.status(r.verdict))
  );
  const items = changesOn(page, changes).filter((c) =>
    matches(
      c.target,
      title(c),
      tr.status(c.kind),
      evaluating.has(c.id) ? tr('Automatic evaluation') : tr.status(c.state),
      projectName(c.project),
      c.content
    )
  );
  const item = items.find((i) => i.id === selected) ?? items[0];
  const mode = !project
    ? tr('All projects')
    : !project.enabled
      ? tr('Learning off')
      : auto
        ? tr('Controlled Full-auto')
        : tr('Semi-automatic');
  function setup() {
    setStep(1);
    setDialog('guide');
  }
  const scopePicker = (
    <select
      aria-label={tr('Project scope')}
      value={scope}
      onChange={(e) => choose(e.target.value)}
    >
      <option value="">{tr('All projects')}</option>
      <option value="global">{tr('Global extensions')}</option>
      {data.projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
  const search = (
    <input
      type="search"
      className="hm-search"
      aria-label={tr('Filter')}
      value={filter}
      onChange={(e) => {
        setFilter(e.target.value);
        select('');
      }}
      placeholder={tr('Filter')}
    />
  );
  const create = (
    <button className="hm-primary" onClick={() => setDialog('editor')}>
      + {tr('New proposal')}
    </button>
  );
  const recent = (limit: number) => (
    <section className="hm-card">
      <div className="hm-row">
        <h2>
          <ClockCounterClockwiseIcon />
          {tr('Recent activity')}
        </h2>
        {page === 'Overview' && (
          <button className="hm-link" onClick={() => go('History')}>
            {tr('View history')}
          </button>
        )}
      </div>
      {activities.slice(0, limit).map(({ change: c, state, time }, i) => (
        <button
          className="hm-activity"
          key={i}
          onClick={() => {
            go(c.state === 'pending' ? 'Inbox' : 'Changes', c.id);
          }}
        >
          <span className={state === 'active' ? 'text-success' : 'text-low'}>
            {tr.status(state)}
          </span>
          <span>
            {!scope && projectName(c.project) + ' · '}
            {title(c)}
          </span>
          <time>{tr.time(time)}</time>
        </button>
      ))}
      {!activities.length && <p>{tr('No changes yet.')}</p>}
    </section>
  );
  const entry = (c: Proposal) => (
    <button
      key={c.id}
      className="hm-entry"
      aria-pressed={page !== 'Overview' && item === c}
      onClick={() => (page === 'Overview' ? go('Inbox', c.id) : select(c.id))}
    >
      <span className="hm-row">
        <strong>{title(c)}</strong>
        <ArrowRightIcon />
      </span>
      <span className="hm-tags">
        <span className="hm-tag">{tr.status(c.kind)}</span>
        {!scope && projectName(c.project)}
        <span className={c.state === 'pending' ? 'text-brand' : 'text-low'}>
          {evaluating.has(c.id)
            ? tr('Automatic evaluation')
            : tr.status(c.state)}
        </span>
      </span>
    </button>
  );
  const first = !project || !project.enabled;
  const overview = (
    <>
      <section className="hm-card hm-row hm-hero">
        <div>
          <small>{tr('Project summary')}</small>
          <h2>
            {first && !pending.length
              ? tr('Learn from completed work')
              : pending.length
                ? tr(
                    evaluating.size ? 'Pending proposals' : 'Waiting for review'
                  ) +
                  ' · ' +
                  pending.length
                : tr('All caught up')}
          </h2>
          <p>
            {!project
              ? tr('Choose a project to configure local learning.')
              : first
                ? tr(
                    'Record new runs on this device. You decide which changes to apply.'
                  )
                : runs.length +
                  ' ' +
                  tr('runs ·') +
                  ' ' +
                  notes.filter((n) => n.content).length +
                  ' ' +
                  tr('active facts')}
          </p>
        </div>
        <button
          className="hm-primary"
          onClick={() =>
            pending.length ? go('Inbox') : first ? setup() : go('Experiences')
          }
        >
          {pending.length
            ? tr(evaluating.size ? 'View proposals' : 'Review proposals')
            : first
              ? tr('Get started')
              : tr('Verify results')}
          <ArrowRightIcon />
        </button>
      </section>
      <div className="hm-grid">
        <section className="hm-card hm-stack">
          <div className="hm-row">
            <h2>
              <TrayIcon />
              {tr(
                evaluating.size ? 'Pending proposals' : 'Needs your decision'
              )}
            </h2>
            <span className="hm-tag">{pending.length}</span>
          </div>
          {pending.slice(0, 3).map(entry)}
          {!pending.length && (
            <>
              <p>
                {tr(
                  'New suggestions will appear here. Review the evidence and compare both versions before approval.'
                )}
              </p>
              <button className="hm-link" onClick={() => go('Library')}>
                {tr('Explore library')} →
              </button>
            </>
          )}
          {pending.length > 3 && (
            <button onClick={() => go('Inbox')}>{tr('View all')}</button>
          )}
        </section>
        <section className="hm-card hm-stack">
          <div className="hm-row">
            <h2>
              <ShieldCheckIcon />
              {tr('Automation and limits')}
            </h2>
            <button className="hm-link" onClick={() => go('Automation')}>
              {tr('Configure')}
            </button>
          </div>
          <div className="hm-row">
            <span>{tr('Current mode')}</span>
            <span className="hm-tag">
              {project ? mode : tr('Project settings')}
            </span>
          </div>
          <p>
            {tr(
              !project
                ? 'Each project has separate automation settings.'
                : auto
                  ? 'Only eligible review skills and overlays can be applied automatically.'
                  : 'You approve each proposal before it takes effect.'
            )}
          </p>
          {auto && (
            <div>
              <div className="hm-row">
                <b>{tr('Pairs started in the last 24 hours')}</b>
                <strong>{auto.used}/5</strong>
              </div>
              <div className="hm-budget">
                {Array.from({ length: 5 }, (_, i) => (
                  <i
                    key={i}
                    className={i < auto.used ? 'bg-brand' : 'bg-secondary'}
                  />
                ))}
              </div>
              <p>
                {auto.used >= 5 && auto.nextSlot
                  ? tr('Next slot') +
                    ' ' +
                    new Date(auto.nextSlot * 1000).toLocaleString(tr.locale)
                  : tr(
                      'One pair tests the same task with current and proposed guidance.'
                    )}
              </p>
            </div>
          )}
          <details>
            <summary>{tr('How does learning work?')}</summary>
            <p>
              {tr(
                'Two independent passing cards can create a project memory. A conflicting result withdraws it. Installed skills stay unchanged.'
              )}
            </p>
          </details>
        </section>
      </div>
      {recent(5)}
    </>
  );
  const error = mutation.error || query.error;
  return (
    <main className="hm flex-1 min-w-0 min-h-0 bg-primary text-normal">
      <header className="bg-secondary">
        <fieldset disabled={busy}>
          <div className="hm-row">
            <div className="hm-tags">
              <h1>
                <BrainIcon className="text-brand" />
                HiveMind
              </h1>
              {scopePicker}
            </div>
            <div className="hm-tags">
              {project && (
                <button
                  onClick={() => go('Automation')}
                  className={project.enabled ? 'text-success' : ''}
                >
                  {mode}
                  {auto ? ' · ' + auto.used + '/5' : ''}
                </button>
              )}
              <button
                aria-label={tr('Refresh')}
                title={tr('Refresh')}
                onClick={() => void query.refetch()}
              >
                <ArrowClockwiseIcon
                  className={query.isFetching ? 'animate-spin' : ''}
                />
              </button>
              <button onClick={setup}>
                <QuestionIcon />
                {tr('Guide')}
              </button>
            </div>
          </div>
          <nav>
            {(Object.keys(areas) as Area[]).map((a) => {
              const Icon = icons[a];
              return (
                <button
                  key={a}
                  aria-current={area === a ? 'page' : undefined}
                  onClick={() => go(a)}
                >
                  <Icon />
                  {tr(a)}
                  {a === 'Inbox' && !!pending.length && (
                    <span className="hm-tag">{pending.length}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </fieldset>
      </header>
      <div className="hm-body" ref={canvas}>
        <fieldset disabled={busy} className="hm-stack">
          {!dialog && error && (
            <p role="alert" className="hm-card text-error">
              {tr.error(error.message)}
              <button
                onClick={() => {
                  mutation.reset();
                  void query.refetch();
                }}
              >
                {tr('Refresh')}
              </button>
            </p>
          )}
          {notice && !dialog && !error && (
            <div role="status" className="hm-row text-success">
              {tr(notice)}
              <button aria-label={tr('Close')} onClick={() => setNotice('')}>
                <XIcon />
              </button>
            </div>
          )}
          {busy && !dialog && <span role="status">{tr('Working…')}</span>}
          {!!areas[area].length && (
            <div className="hm-row">
              <div className="hm-segments">
                {areas[area].map((p) => (
                  <button
                    key={p}
                    aria-pressed={page === p}
                    onClick={() => go(p)}
                  >
                    {tr(p)}
                  </button>
                ))}
              </div>
              {area === 'Library' && create}
            </div>
          )}
          {page === 'Overview' && overview}
          {page === 'Automation' && (
            <>
              <section className="hm-card hm-stack">
                <div className="hm-row">
                  <h2>{tr('Local learning')}</h2>
                  {scopePicker}
                </div>
                {project ? (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={project.enabled}
                        onChange={(e) => {
                          if (
                            !e.target.checked &&
                            !window.confirm(
                              tr(
                                'Stop recording new runs? Sharing will also be turned off.'
                              )
                            )
                          )
                            return;
                          send({
                            action: 'learning',
                            project: scope,
                            enabled: e.target.checked,
                          });
                        }}
                      />
                      {tr('Record new card runs for')} {project.name}
                    </label>
                    <div className="hm-row">
                      <strong>
                        HiveRouter ·{' '}
                        {tr(
                          !data.routerReady
                            ? 'Offline'
                            : data.keyReady
                              ? 'Key connected'
                              : data.managedRouter
                                ? 'Ready to connect'
                                : 'Manual setup required'
                        )}
                      </strong>
                      {data.managedRouter && !data.keyReady && (
                        <button
                          className="hm-entry"
                          onClick={() => send({ action: 'connect_router' })}
                        >
                          {tr('Connect managed key')}
                        </button>
                      )}
                    </div>
                    <p>
                      {tr(
                        data.managedRouter
                          ? 'HiveDeck manages a dedicated key on this computer.'
                          : data.keyReady
                            ? 'Uses the configured HiveRouter API key'
                            : 'Allow management of the embedded router or set HIVEDECK_ROUTER_API_KEY.'
                      )}
                    </p>
                    {project.enabled && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={!data.canShare && !project.sharing}
                          checked={project.sharing}
                          onChange={(e) => {
                            if (
                              e.target.checked &&
                              !data.feedbackReady &&
                              data.managedRouter &&
                              !window.confirm(
                                tr(
                                  'Enable local recording and verified feedback in HiveRouter for API keys?'
                                )
                              )
                            )
                              return;
                            send({
                              action: 'sharing',
                              project: scope,
                              enabled: e.target.checked,
                            });
                          }}
                        />
                        {tr(
                          'Share verified results from single-model Auto runs without additional model calls'
                        )}
                      </label>
                    )}
                    <p>
                      {tr(
                        data.feedbackReady
                          ? 'Router accepts verified feedback'
                          : 'Router feedback is off or unavailable'
                      )}{' '}
                      · {tr('Runs sent')} {project.feedbackSent ?? 0} ·{' '}
                      {tr('Pending verified outcomes')}{' '}
                      {project.feedbackPending ?? 0}
                    </p>
                    <div className="hm-row">
                      {data.canShare && (
                        <button
                          className="hm-entry"
                          onClick={() => {
                            if (
                              window.confirm(
                                tr(
                                  'Enable recording and sharing for all current projects and allow verified feedback in HiveRouter? This does not start paid replays.'
                                ) +
                                  ' ' +
                                  data.projects.length
                              )
                            )
                              send({
                                action: 'sharing',
                                project: scope,
                                enabled: true,
                                projects: data.projects
                                  .filter((p) => p.id !== scope)
                                  .map((p) => p.id),
                              });
                          }}
                        >
                          {tr('Enable recording and sharing for all projects')}{' '}
                          ({data.projects.length})
                        </button>
                      )}
                      {data.projects.some((p) => p.sharing) && (
                        <button
                          className="hm-entry"
                          onClick={() => {
                            if (
                              window.confirm(
                                tr(
                                  'Stop sharing for all projects and discard pending feedback?'
                                )
                              )
                            )
                              send({
                                action: 'sharing',
                                project: scope,
                                enabled: false,
                                projects: data.projects
                                  .filter((p) => p.id !== scope)
                                  .map((p) => p.id),
                              });
                          }}
                        >
                          {tr('Stop sharing for all projects')}
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <p>{tr('Choose a project to configure local learning.')}</p>
                )}
              </section>
              {project && (project.enabled || auto) && (
                <>
                  {!auto && (
                    <div className="hm-grid">
                      <button
                        className="hm-entry"
                        aria-pressed={!automatic}
                        onClick={() => setAutomatic(false)}
                      >
                        <strong>{tr('Semi-automatic')}</strong>
                        <span>
                          {tr(
                            'You approve each proposal before it takes effect.'
                          )}
                        </span>
                      </button>
                      <button
                        className="hm-entry"
                        aria-pressed={automatic}
                        onClick={() => setAutomatic(true)}
                      >
                        <strong>{tr('Controlled Full-auto')}</strong>
                        <span>
                          {tr(
                            'Replay a task with and without the proposed guidance. Both runs use tokens.'
                          )}
                        </span>
                      </button>
                    </div>
                  )}
                  <FullAuto
                    key={scope + String(automatic) + String(!!auto)}
                    data={data}
                    project={scope}
                    send={send}
                    configure={automatic || !!auto}
                  />
                </>
              )}
            </>
          )}
          {page === 'Experiences' && (
            <>
              <div className="hm-row">
                <h2>{tr('Verify results')}</h2>
                {search}
              </div>
              <p>
                {tr(
                  'Latest 500 captured runs across all projects. Report only checks you verified. A completed process alone has no verdict.'
                )}
              </p>
              {filteredRuns.map((r) => (
                <Evidence
                  key={r.id}
                  run={r}
                  send={send}
                  enabled={
                    !!data.projects.find((p) => p.id === r.project)?.enabled
                  }
                />
              ))}
              {!filteredRuns.length && (
                <p className="hm-card">
                  {tr(
                    filter ? 'No matching results.' : 'No captured runs yet.'
                  )}
                </p>
              )}
              <Scores runs={runs} field="check" />
            </>
          )}
          {page === 'Memories' && (
            <>
              <p>
                {tr(
                  'Two independent passing cards can create a project memory. A conflicting result withdraws it. Installed skills stay unchanged.'
                )}
              </p>
              {notes.map((n) => (
                <section key={n.project + n.check} className="hm-card">
                  <div className="hm-row">
                    <strong>
                      {n.check} · {projectName(n.project)}
                    </strong>
                    {n.content && (
                      <button
                        onClick={() => {
                          if (
                            window.confirm(
                              tr('Revoke this memory?') + ' ' + n.check
                            )
                          )
                            send({
                              action: 'revoke',
                              project: n.project,
                              check: n.check,
                            });
                        }}
                      >
                        {tr('Revoke')}
                      </button>
                    )}
                  </div>
                  <p>{n.content || tr('Withdrawn')}</p>
                  {runs.some(
                    (r) =>
                      r.project === n.project &&
                      r.check === n.check &&
                      r.verdict !== 'unknown'
                  ) && (
                    <details>
                      <summary>{tr('Related verified cards')}</summary>
                      {runs
                        .filter(
                          (r) =>
                            r.project === n.project &&
                            r.check === n.check &&
                            r.verdict !== 'unknown'
                        )
                        .map((r) => (
                          <button
                            key={r.id}
                            className="hm-link"
                            onClick={() => {
                              choose(n.project);
                              go('Experiences');
                              setFilter(r.card);
                            }}
                          >
                            {r.card} · {tr.status(r.verdict)}
                          </button>
                        ))}
                    </details>
                  )}
                </section>
              ))}
              {!notes.length && (
                <p className="hm-card">{tr('No verified facts yet.')}</p>
              )}
            </>
          )}
          {page === 'Skills' && (
            <>
              <section className="hm-card hm-stack">
                <div className="hm-row">
                  <h2>{tr('Installed · Extensions')}</h2>
                  <span className="hm-tag">{skills.length}</span>
                </div>
                <p>
                  {tr(
                    'Only add project guidance. The installed skill remains unchanged.'
                  )}
                </p>
                {skills.map((s) => (
                  <div key={s.target} className="hm-skill">
                    <div className="hm-row">
                      <strong>
                        {s.target} · {s.version}
                      </strong>
                      <span className={s.enabled ? 'text-success' : 'text-low'}>
                        {tr(s.enabled ? 'Enabled' : 'Disabled')}
                      </span>
                    </div>
                    <p>
                      {s.roles.join(', ')} ·{' '}
                      {s.clis.join(', ') || tr('Supported CLIs')}
                    </p>
                    <SourceSkill target={s.target} />
                  </div>
                ))}
                {!skills.length && (
                  <p>{tr('No installed skills in this scope.')}</p>
                )}
              </section>
            </>
          )}
          {page === 'Agent Performance' && (
            <Scores runs={runs} field="executor" />
          )}
          {page === 'Compare A/B' && data.replay && (
            <Replay
              key={scope + testId}
              initialChange={testId}
              project={scope}
              data={data}
              send={send}
              busy={busy}
            />
          )}
          {page === 'Quick Python test' && (
            <QuickTest
              project={project}
              data={data}
              changes={changes}
              pending={pending}
              busy={busy}
              send={send}
            />
          )}
          {['Inbox', 'Commands', 'Prompts', 'Skills', 'Changes'].includes(
            page
          ) && (
            <>
              <div className="hm-row">
                <h2>
                  {tr(
                    page === 'Skills'
                      ? 'Project overlays and learned skills'
                      : page
                  )}{' '}
                  · {items.length}
                </h2>
                <div className="hm-tags">
                  {search}
                  {page === 'Inbox' && create}
                </div>
              </div>
              {item ? (
                <div className="hm-split" data-detail={selected === item.id}>
                  <div className="hm-choices">{items.map(entry)}</div>
                  <button className="hm-back" onClick={() => select('')}>
                    ← {tr('Back')}
                  </button>
                  <Review
                    key={item.id}
                    data={data}
                    item={item}
                    send={send}
                    onTest={
                      item.state === 'pending'
                        ? () => {
                            choose(item.project);
                            go('Compare A/B');
                            setTest(item.id);
                          }
                        : undefined
                    }
                  />
                </div>
              ) : (
                <p className="hm-card">
                  {tr(
                    filter
                      ? 'No matching results.'
                      : page === 'Inbox'
                        ? 'No pending proposals.'
                        : 'No changes in this scope.'
                  )}
                </p>
              )}
            </>
          )}
          {page === 'Changes' && recent(500)}
        </fieldset>
      </div>
      {dialog && (
        <Modal
          title={tr(dialog === 'guide' ? 'Get started' : 'New proposal')}
          close={() => {
            if (!busy) setDialog(null);
          }}
        >
          <fieldset className="hm-stack" disabled={busy}>
            {error && (
              <p role="alert" className="text-error">
                {tr.error(error.message)}
              </p>
            )}
            {dialog === 'editor' ? (
              <>
                {scopePicker}
                {project ? (
                  <Editor key={scope} data={data} project={scope} send={send} />
                ) : (
                  <p>{tr('Choose a project before creating a proposal.')}</p>
                )}
              </>
            ) : (
              <>
                <small>
                  {tr('Step')} {step}/3
                </small>
                {step === 1 && (
                  <>
                    <h2>{tr('Choose a project')}</h2>
                    <p>
                      {tr(
                        'Each project has its own learning history and permissions.'
                      )}
                    </p>
                    {scopePicker}
                  </>
                )}
                {step === 2 && (
                  <>
                    <h2>
                      {tr('Local learning')} · {project?.name}
                    </h2>
                    <p>
                      {tr(
                        'Record new runs on this device. You decide which changes to apply.'
                      )}
                    </p>
                    <p>
                      {tr(
                        'This step does not enable sharing or automatic replay.'
                      )}
                    </p>
                  </>
                )}
                {step === 3 && (
                  <>
                    <h2>{tr('What happens next?')}</h2>
                    <p>
                      {tr(
                        'Verify a completed task or configure automatic testing. Scripts and Captain prompts always need your review.'
                      )}
                    </p>
                    <button
                      onClick={() => {
                        setDialog(null);
                        go('Experiences');
                      }}
                    >
                      {tr('Verify results')}
                    </button>
                    <button
                      onClick={() => {
                        setDialog(null);
                        go('Automation');
                      }}
                    >
                      {tr('Configure automation')}
                    </button>
                  </>
                )}
                <div className="hm-row">
                  <button
                    onClick={() =>
                      step === 1 ? setDialog(null) : setStep(step - 1)
                    }
                  >
                    {tr(step === 1 ? 'Cancel' : 'Back')}
                  </button>
                  <button
                    className="hm-primary"
                    disabled={!project}
                    onClick={() => {
                      if (step === 2 && !project?.enabled)
                        send({
                          action: 'learning',
                          project: scope,
                          enabled: true,
                        });
                      else if (step === 3) {
                        setDialog(null);
                        go('Overview');
                      } else setStep(step + 1);
                    }}
                  >
                    {tr(
                      step === 3
                        ? 'Done'
                        : step === 2 && !project?.enabled
                          ? 'Enable local learning'
                          : 'Continue'
                    )}
                  </button>
                </div>
              </>
            )}
          </fieldset>
        </Modal>
      )}
    </main>
  );
}
