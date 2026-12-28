import { byIssue, resultState } from './results';
import {
  verificationStatus,
  verificationHint,
  selectable,
} from './verification';
import { Activity, TestSummary, Scope } from './Carbon';
import { useAppNavigation } from '@/shared/hooks/useAppNavigation';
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
  const navigation = useAppNavigation();
  const tr = useMind();
  const client = useQueryClient();
  const [page, setPage] = useState<Page>('Overview');
  const query = useQuery({
    ...hiveQuery,
    refetchInterval: (q) =>
      page === 'Experiences' ||
      q.state.data?.automation.settings.length ||
      q.state.data?.changes.some(
        (c) => c.job === 'queued' || c.job === 'running'
      )
        ? 4000
        : false,
  });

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
    setPage(
      target === 'Tests'
        ? 'Experiences'
        : target in areas
          ? (areas[target as Area][0] ?? target)
          : target
    );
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
    matches(
      r.card,
      projectName(r.project),
      r.executor,
      r.check,
      tr.status(resultState(r)),
      ...(r.observation?.checks.map((c) => c.command) ?? [])
    )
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
  const accepted = runs.filter(
    (r) => r.verdict === 'pass' || r.verdict === 'fail'
  );
  const latest = runs[0];
  const actionable = pending.filter((c) => !evaluating.has(c.id));
  const metrics = [
    [tr('Crew runs'), runs.length],
    [tr('Verified'), accepted.length],
    [tr('Active facts'), notes.filter((n) => n.content).length],
    [tr('Inbox'), actionable.length],
  ];
  const repoList = data.repos.filter((r) => r.project === scope);
  const trusted =
    !!repoList.length && repoList.every((r) => r.trustState === 'trusted');
  const available = !!repoList.length && repoList.every(selectable);
  const verification = (p: Snapshot['projects'][number]) =>
    verificationStatus(
      p,
      data.repos.filter((r) => r.project === p.id),
      data.observationDefault
    );
  const hint = project ? verificationHint(verification(project)) : null;
  const statusBadge = (p: Snapshot['projects'][number]) => {
    const state = verification(p);
    const tone =
      state === 'Verification on'
        ? 'text-success'
        : state === 'Verification off' || p.configured
          ? 'text-low'
          : 'text-warning';
    return (
      <span className={`hm-verification ${tone}`} role="status">
        {!p.configured && (
          <span className="text-low">
            {tr(p.observation == null ? 'Inherit' : 'Project override')} ·{' '}
          </span>
        )}
        {tr(state)}
      </span>
    );
  };
  const gitNote = (
    <div className="hm-row">
      <b>
        <ShieldCheckIcon /> {tr('Git permissions')}
      </b>
      <small>{tr('Unchanged')}</small>
    </div>
  );
  const resources = (
    <section className="hm-card hm-stack">
      <h2>{tr('Background resources')}</h2>
      {page === 'Automation' && <div className="carbon-net" aria-hidden />}
      <div className="hm-row">
        <span>HiveRouter</span>
        <button
          className="hm-link"
          onClick={() => {
            sessionStorage.setItem('hivemind:resources', '1');
            navigation.goToRouter();
          }}
        >
          {tr(data.routerReady ? 'Open Router' : 'Offline')} →
        </button>
      </div>
      {auto && (
        <>
          <small>{tr('Pairs started in the last 24 hours')}</small>
          <strong>
            {auto.used}
            {auto.limit ? ' / ' + auto.limit : ''}
          </strong>
          {auto.limit && <progress value={auto.used} max={auto.limit} />}
        </>
      )}
      <p>
        {project?.waiting && auto
          ? tr(project.waiting)
          : tr('Captain and Crew take priority.')}
      </p>
      {gitNote}
    </section>
  );

  const overview = (
    <>
      <section className="hm-card hm-hero">
        <div>
          <small>● HiveMind　/　{mode}</small>
          <h2>
            {actionable.length
              ? tr('Waiting for review') + ' · ' + actionable.length
              : latest
                ? latest.card + ' · ' + tr.status(resultState(latest))
                : tr(first ? 'Learn from completed work' : 'All caught up')}
          </h2>
          <p>
            {latest
              ? [
                  latest.executor === 'unknown' ? 'Crew' : latest.executor,
                  latest.check,
                  tr.time(latest.time),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : tr('No captured runs yet.')}
          </p>
          <div className="hm-tags">
            <button
              className="hm-primary"
              onClick={() =>
                go(
                  actionable.length
                    ? 'Inbox'
                    : latest
                      ? 'Experiences'
                      : 'Automation'
                )
              }
            >
              {tr(
                actionable.length
                  ? 'Review proposals'
                  : latest
                    ? 'View evidence'
                    : 'Automation'
              )}{' '}
              <ArrowRightIcon />
            </button>
            {latest && (
              <button className="hm-link" onClick={() => go('Automation')}>
                {tr('Automation')} →
              </button>
            )}
          </div>
        </div>
      </section>
      <div className="hm-card carbon-metrics">
        {metrics.map(([label, value], i) => (
          <button
            key={label}
            onClick={() =>
              go(
                (['Experiences', 'Experiences', 'Memories', 'Inbox'] as const)[
                  i
                ]
              )
            }
          >
            <small>{label}</small>
            <strong>{value}</strong>
          </button>
        ))}
      </div>
      <div className="carbon-columns">
        <section className="hm-card hm-stack">
          <div className="hm-row">
            <h2>{tr('Recent activity')}</h2>
            <button className="hm-link" onClick={() => go('Experiences')}>
              {tr('View all')} →
            </button>
          </div>
          {runs.slice(0, 4).map((r) => (
            <button
              className="hm-activity"
              key={r.id}
              onClick={() => {
                go('Experiences');
                setFilter(r.card);
              }}
            >
              <strong>{r.card}</strong>
              <span
                className={r.verdict === 'pass' ? 'text-success' : 'text-low'}
              >
                {r.check || r.executor} · {tr.status(resultState(r))}
              </span>
              <time>{tr.time(r.time)}</time>
            </button>
          ))}
          {!runs.length && <p>{tr('No captured runs yet.')}</p>}
        </section>
        {resources}
      </div>
      {pending.length > 0 && (
        <div>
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
        </div>
      )}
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
          {area === 'Library' && (
            <div className="carbon-metrics hm-card carbon-shelf">
              {(
                [
                  [tr('Skills'), skills.length, 'Skills'],
                  [
                    tr('Active facts'),
                    notes.filter((n) => n.content).length,
                    'Memories',
                  ],
                  [tr('Pending proposals'), pending.length, 'Inbox'],
                ] as const
              ).map(([name, n, target]) => (
                <button key={name} onClick={() => go(target)}>
                  <small>{name}</small>
                  <strong>{n}</strong>
                </button>
              ))}
            </div>
          )}
          {area === 'History' && <Activity runs={runs} />}
          {page === 'Experiences' && (
            <>
              {data.checking
                ?.filter((c) => !scope || c.project === scope)
                .map((c) => (
                  <div className="hm-card hm-row" role="status" key={c.id}>
                    <b>{c.card}</b>
                    {tr('Verifying')}
                  </div>
                ))}
              <TestSummary runs={filteredRuns} />
            </>
          )}
          {page === 'Inbox' && (
            <section className="hm-card carbon-inbox">
              <h2>
                {tr('Inbox')} · {actionable.length}
              </h2>
              <p>
                {tr(
                  actionable.length
                    ? 'Review proposals'
                    : 'No pending proposals.'
                )}
              </p>
            </section>
          )}
          {page === 'Overview' && overview}
          {page === 'Automation' && (
            <>
              <div className="carbon-columns">
                <section className="hm-card hm-stack">
                  <h2>{tr('Automation')}</h2>
                  {project ? (
                    <>
                      <div className="hm-row">
                        <strong>{tr('Crew verification')}</strong>
                        {project.configured ? (
                          <span className="hm-tag">
                            {tr('Project settings')}
                          </span>
                        ) : (
                          <select
                            aria-label={tr('Crew verification')}
                            value={
                              project.observation == null
                                ? 'inherit'
                                : String(project.observation)
                            }
                            onChange={(event) => {
                              const value = event.target.value;
                              if (
                                value === 'true' &&
                                !trusted &&
                                !window.confirm(
                                  tr(
                                    'Allow local test scripts in isolated worktrees for these repositories, including future projects using them?'
                                  ) +
                                    '\n' +
                                    repoList.map((r) => r.name).join('\n')
                                )
                              )
                                return;
                              send({
                                action: 'observation',
                                revoke: false,
                                repos: repoList.map((r) => r.id),
                                project: scope,
                                enabled:
                                  value === 'inherit' ? null : value === 'true',
                                grant: value === 'true' && !trusted,
                              });
                            }}
                          >
                            <option value="inherit">{tr('Inherit')}</option>
                            <option value="true" disabled={!available}>
                              {tr('Enabled')}
                            </option>
                            <option value="false">{tr('Disabled')}</option>
                          </select>
                        )}
                      </div>
                      {!project.configured && (
                        <div className="hm-verification-summary">
                          {statusBadge(project)}
                          <p>
                            {project.observation == null && (
                              <>
                                {tr('Shared HiveMind policy')} ·{' '}
                                {tr(
                                  data.observationDefault == null
                                    ? 'Unknown status'
                                    : data.observationDefault
                                      ? 'Enabled'
                                      : 'Disabled'
                                )}
                                .{' '}
                              </>
                            )}{' '}
                            {hint && tr(hint)}
                          </p>
                        </div>
                      )}
                      {Boolean(project.trusted) && (
                        <button
                          className="hm-link"
                          onClick={() => {
                            if (
                              window.confirm(
                                tr(
                                  'Revoke local observation for all projects sharing these repositories?'
                                )
                              )
                            )
                              send({
                                action: 'observation',
                                project: scope,
                                repos: repoList.map((r) => r.id),
                                grant: false,
                                enabled: false,
                                revoke: true,
                              });
                          }}
                        >
                          {tr('Revoke repository trust')}
                        </button>
                      )}
                      <div className="hm-row">
                        <strong>{tr('Local learning')}</strong>
                        <span>
                          {tr(project.enabled ? 'Enabled' : 'Disabled')}
                        </span>
                      </div>
                      <div className="hm-row">
                        <strong>HiveRouter</strong>
                        <span>
                          {tr('Verified feedback')} ·{' '}
                          {project.feedbackSent ?? 0}
                        </span>
                      </div>
                    </>
                  ) : (
                    scopePicker
                  )}
                </section>
                {resources}
              </div>
              <Scope data={data} send={send} />
              <section className="hm-card">
                <h2>{tr('Project settings')}</h2>
                {data.projects.map((p) => (
                  <button
                    key={p.id}
                    className="hm-activity"
                    onClick={() => choose(p.id)}
                  >
                    <strong>{p.name}</strong>
                    {statusBadge(p)}
                    <span>{p.waiting ? tr(p.waiting) : '→'}</span>
                  </button>
                ))}
              </section>
              <details className="hm-card">
                <summary>{tr('Advanced settings')}</summary>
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
                            {tr(
                              'Enable recording and sharing for all projects'
                            )}{' '}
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
              </details>
            </>
          )}
          {page === 'Experiences' && (
            <>
              <div className="hm-row">
                <h2>{tr('Crew test results')}</h2>
                {search}
              </div>
              <p>
                {tr(
                  'Latest 500 runs across projects. Expand an issue for checks and corrections. Missing evidence requires no action.'
                )}
              </p>
              {filteredRuns.length > 0 && (
                <div className="hm-card hm-results">
                  {byIssue(filteredRuns).map((group) => {
                    const latestRun = group[0];
                    const state = resultState(latestRun);
                    return (
                      <details key={latestRun.project + '/' + latestRun.card}>
                        <summary>
                          <span>
                            <b>{latestRun.card}</b> · {group.length}{' '}
                            {tr('runs')}
                          </span>
                          <span>
                            {!scope && projectName(latestRun.project) + ' · '}
                            {latestRun.executor}
                          </span>
                          <span>{tr.time(latestRun.time)}</span>
                          <b data-state={state}>{tr.status(state)}</b>
                        </summary>
                        {group.map((r) => (
                          <Evidence
                            key={r.id + ':' + r.revision}
                            checks={data.checks ?? []}
                            run={r}
                            send={send}
                            enabled={
                              !!data.projects.find((p) => p.id === r.project)
                                ?.enabled
                            }
                          />
                        ))}
                      </details>
                    );
                  })}
                </div>
              )}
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
                            {r.card} · {tr.status(resultState(r))}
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
