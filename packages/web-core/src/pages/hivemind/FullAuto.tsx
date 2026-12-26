import { useMind } from './useMind';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  benchmarkOptions,
  replayCost,
  replayModels,
  type Snapshot,
} from './model';

const field =
  'rounded border border-border bg-secondary text-normal p-2 min-w-0 max-w-full';
export function FullAuto({
  configure,
  project,
  data,
  send,
}: {
  configure: boolean;
  project: string;
  data: Snapshot;
  send: (body: object) => void;
}) {
  const tr = useMind();
  const trials = data.automation.trials.filter((t) => t.project === project);
  const revisions =
    data.automation.refinements?.filter((r) =>
      data.changes.some((c) => c.project === project && c.id === r.parent)
    ) ?? [];
  const reviews =
    data.automation.reviews?.filter((r) => r.project === project) ?? [];
  const [modelReview, setModelReview] = useState(true);
  const current = data.automation.settings.find((s) => s.project === project);
  const local = data.replay.localModel;
  const [route, setRoute] = useState(local ? 'ollama' : 'hiverouter');
  const [bulk, setBulk] = useState(false);
  const others = data.projects.filter(
    (p) =>
      p.id !== project &&
      !data.automation.settings.some((s) => s.project === p.id)
  );
  const [remote, setRemote] = useState('');
  const [consent, setConsent] = useState(false);
  const models = useQuery({
    queryKey: ['hivemind', 'replay-models', data.keyReady],
    queryFn: replayModels,
    enabled: configure && !current && route !== 'ollama',
    retry: false,
    staleTime: 60000,
  });
  const options = benchmarkOptions(models.data);
  const selected = remote || options.preferred;
  const model =
    route === 'ollama'
      ? local
      : !models.error && !models.isFetching && models.data?.includes(selected)
        ? selected
        : '';
  const codex = route === 'codex';
  const jobs = data.automation.results.filter(
    (r) =>
      !r.reason &&
      data.changes.some((c) => c.project === project && r.id === c.id)
  );
  return (
    <section className="hm-card hm-stack">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="font-medium text-high">{tr('Controlled Full-auto')}</h2>
        {current && (
          <>
            <span className="text-brand">
              {current.route} · {current.model}
            </span>
            <button
              className={field + ' ml-auto'}
              onClick={() => {
                if (
                  !window.confirm(
                    tr(
                      'Stopping prevents further automatic requests and rollback. Active guidance stays available in History & Rollback.'
                    )
                  )
                )
                  return;
                setConsent(false);
                send({ action: 'full_auto', project, config: null });
              }}
            >
              {tr('Stop Full-auto')}
            </button>
            {data.automation.settings.length > 1 && (
              <button
                className={field}
                onClick={() => {
                  if (
                    window.confirm(
                      tr(
                        'Stop Full-auto for all projects? Active guidance stays in place and automatic rollback stops.'
                      )
                    )
                  )
                    send({
                      action: 'full_auto',
                      project,
                      projects: data.automation.settings
                        .map((s) => s.project)
                        .filter((id) => id !== project),
                      config: null,
                    });
                }}
              >
                {tr('Stop Full-auto for all projects')}
              </button>
            )}
          </>
        )}
      </div>
      <details>
        <summary>{tr('Rules for applying and reverting changes')}</summary>
        <p>
          {tr(
            'Replay five distinct cards. Apply generated review skills and overlays with no lost passes or new blockers. Require a test win or five equally passing pairs within efficiency limits, with at least three wins of 5+ points and an average gain of 5+ points. Revert after two consecutive verified failures on different cards using the same guidance and check.'
          )}
        </p>
        <p className="text-base text-low">
          {tr(
            'Scripts, Captain prompts and custom instructions require review. Replay edits stay in Docker. After an automatic rejection, HiveMind can test up to two revised versions using the same five-pair daily budget. Rejecting a suggestion yourself ends that chain.'
          )}
        </p>
      </details>
      {current ? (
        <>
          <p>
            <progress
              className="w-full"
              aria-label={tr('Rolling budget')}
              value={current.used}
              max={5}
            />
            {current.used}
            {tr('/5 model pairs started in the last 24 hours ·')} {jobs.length}{' '}
            {tr('pending evaluations')}{' '}
          </p>
          <p className="text-base text-low">
            {current.modelReview
              ? tr('Model-written review steps · new cards only')
              : tr(
                  'Local templates · stop and re-enable to switch to model review'
                )}
            {current.modelReview && current.reviewSlot
              ? ' ' +
                tr('· Next analysis available') +
                ' ' +
                new Date(current.reviewSlot * 1000).toLocaleString(tr.locale)
              : ''}
          </p>
          {current.used >= 5 &&
            jobs.some(
              (j) => j.last !== 'running' && j.last !== 'interrupted'
            ) && (
              <p className="text-brand">
                {tr('Waiting for budget')}{' '}
                {current.nextSlot
                  ? ' ' +
                    tr('· Next slot') +
                    ' ' +
                    new Date(current.nextSlot * 1000).toLocaleString(tr.locale)
                  : ''}
              </p>
            )}
          {jobs.map((j) => (
            <p key={j.id}>
              {data.changes.find((c) => c.id === j.id)?.target} · {j.samples}
              {tr('/5 scored ·')} {j.wins} {tr('test')}{' '}
              {j.wins === 1 ? tr('win') : tr('wins')} ·{' '}
              {j.last === 'running'
                ? tr('Running')
                : j.last === 'interrupted'
                  ? tr('Interrupted · checking recovery eligibility')
                  : current.used >= 5
                    ? tr('Queued')
                    : j.last
                      ? tr('Last result ·') + ' ' + tr.status(j.last)
                      : tr('Waiting for matching tasks')}
            </p>
          ))}
          <p className="text-base text-low">
            {tr(
              'Stopping prevents further automatic requests and rollback. Active guidance stays available in History & Rollback.'
            )}
          </p>
        </>
      ) : (
        configure && (
          <>
            <h3>{tr('Choose where the model runs')}</h3>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label={tr('Automatic replay engine')}
                className={field}
                value={route}
                onChange={(e) => {
                  setRoute(e.target.value);
                  setRemote('');
                  setConsent(false);
                }}
              >
                {local && (
                  <option value="ollama">
                    {tr('Local Ollama ·')} {local}
                  </option>
                )}
                <option value="hiverouter">
                  {tr('HiveRouter · bounded agent')}
                </option>
                <option value="codex" disabled={!data.automation.cli}>
                  {tr('HiveRouter · Codex CLI')}{' '}
                  {!data.automation.cli ? ' ' + tr('(image required)') : ''}
                </option>
              </select>
              {route !== 'ollama' && (
                <select
                  aria-label={tr('Automatic replay model')}
                  className={field}
                  value={model || ''}
                  onChange={(e) => {
                    setRemote(e.target.value);
                    setConsent(false);
                  }}
                >
                  <option value="" disabled>
                    {models.isFetching ? tr('Loading…') : tr('Select a model')}
                  </option>
                  {options.auto.length > 0 && (
                    <optgroup label={tr('Auto policies')}>
                      {options.auto.map((m) => (
                        <option key={m} value={m}>
                          {m}
                          {m === options.preferred
                            ? ' · ' + tr('Recommended')
                            : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label={tr('Models and combos')}>
                    {options.direct.map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </optgroup>
                </select>
              )}
            </div>
            {route !== 'ollama' && models.data && (
              <div>
                <button
                  className={field}
                  disabled={models.isFetching}
                  onClick={() => void models.refetch()}
                >
                  {tr('Refresh models')}
                </button>
              </div>
            )}
            {route !== 'ollama' && models.data && (
              <p className="text-low">
                {tr(
                  options.auto.length
                    ? 'Both versions run on the same model. A model change invalidates the comparison.'
                    : 'No Auto policies available. Check Auto Routing and key permissions.'
                )}
              </p>
            )}
            {route !== 'ollama' && (models.error || models.data === null) && (
              <div role="status" className="flex gap-2 items-center">
                {models.error
                  ? tr.error(models.error.message)
                  : tr(
                      'HiveRouter is unavailable. Local learning still works.'
                    )}
                <button
                  className={field}
                  disabled={models.isFetching}
                  onClick={() => void models.refetch()}
                >
                  {tr('Refresh models')}
                </button>
              </div>
            )}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={modelReview}
                onChange={(e) => {
                  setModelReview(e.target.checked);
                  setConsent(false);
                }}
              />
              <span>
                {tr(
                  'Let the selected model analyze rejected guidance and compose conditional review steps. Test only on new cards.'
                )}
              </span>
            </label>
            {others.length > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={bulk}
                  onChange={(e) => {
                    setBulk(e.target.checked);
                    setConsent(false);
                  }}
                />
                {tr('Apply to all current projects without Full-auto')} (
                {others.length + 1})
              </label>
            )}
            {bulk && (
              <p>
                {tr(
                  'Recording will be enabled. Each project has a separate budget of up to five pairs per day.'
                )}{' '}
                {data.projects
                  .filter((p) => p.id === project || others.includes(p))
                  .map((p) => p.name)
                  .join(', ')}
              </p>
            )}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>
                {tr(
                  bulk
                    ? 'Allow background replay of past and future tasks for the listed projects. Send task titles, guidance and'
                    : 'Allow background replay of this project’s historical and future tasks, including pending suggestions and revisions of automatically rejected guidance. Send task titles, guidance and'
                )}{' '}
                {codex
                  ? tr(
                      'selected files, local source dependencies, tests and shell output'
                    )
                  : tr('source excerpts')}{' '}
                {tr('to')}{' '}
                {route === 'ollama'
                  ? tr('local Ollama')
                  : tr('HiveRouter and its providers')}
                {tr('. Up to 5 pairs per 24 hours,')} {codex ? 80 : 10}{' '}
                {tr('calls per pair.')}{' '}
                {modelReview &&
                  tr(
                    'Allow one additional analysis call per 24 hours using the rejected guidance and numeric replay results.'
                  ) + ' '}
                {route !== 'ollama' &&
                  tr('Providers may be external and charge for usage.')}
              </span>
            </label>
            <button
              className="hm-primary"
              disabled={!consent || !model}
              onClick={() => {
                if (
                  bulk &&
                  !window.confirm(
                    tr(
                      'Enable replay and potential provider charges for all listed projects?'
                    ) +
                      ' ' +
                      (others.length + 1)
                  )
                )
                  return;
                send({
                  action: 'full_auto',
                  projects: bulk ? others.map((p) => p.id) : [],
                  project,
                  config: { model, route, consent, model_review: modelReview },
                });
              }}
            >
              {tr('Enable Full-auto')}
            </button>
          </>
        )
      )}
      {reviews.length > 0 && (
        <div className="border-t border-border pt-3 space-y-2">
          <h3 className="text-high font-medium">{tr('Model analysis')}</h3>
          {reviews.map((r) => (
            <div className="space-y-1 break-words" key={r.parent}>
              <p>
                {data.changes.find((c) => c.id === r.parent)?.target} ·{' '}
                {r.model} ·{' '}
                {r.status === 'used'
                  ? tr('Analysis complete')
                  : tr.status(r.status)}
              </p>
              {r.analysis &&
                (r.status === 'failed' ? (
                  <p className="text-error text-base">{r.analysis}</p>
                ) : (
                  <details open={!/\d/.test(r.analysis)} className="text-base">
                    <summary className="text-low cursor-pointer">
                      {tr(
                        'Model hypothesis · verify any numbers against the replay scores'
                      )}
                    </summary>
                    <p>{r.analysis}</p>
                  </details>
                ))}
              {r.metrics && (
                <p className="text-base text-low">
                  {r.metrics.tokens?.toLocaleString(tr.locale) ?? '—'}{' '}
                  {tr('tokens ·')}{' '}
                  {r.metrics.usd === null
                    ? tr('Cost unavailable')
                    : replayCost(
                        r.metrics.usd,
                        r.metrics.estimated,
                        tr.locale
                      )}{' '}
                  · {(r.metrics.ms / 1000).toFixed(1)} s
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      {revisions.length > 0 && (
        <div className="border-t border-border pt-3 space-y-2">
          <h3 className="text-high font-medium">
            {tr('Automatic refinements')}
          </h3>
          {revisions.map((r) => {
            const original = data.changes.find((c) => c.id === r.parent);
            const child = data.changes.find((c) => c.id === r.child);
            const decision = data.automation.results.find(
              (j) => j.id === r.child
            )?.reason;
            return (
              <div className="space-y-1" key={r.parent}>
                <p className="font-medium">
                  {original?.target} ·{' '}
                  {child
                    ? tr('Revision') +
                      ' ' +
                      r.depth +
                      ' ' +
                      tr('of 2 ·') +
                      ' ' +
                      tr.status(r.strategy ?? '') +
                      ' · ' +
                      tr.status(child.state)
                    : tr('Stopped')}
                </p>
                {decision && (
                  <p className="text-brand">{tr.status(decision)}</p>
                )}
                <p className="text-low text-base">
                  {tr('Rejected version ·')} {tr.status(r.diagnosis)}
                </p>
                {child && (
                  <details className="text-base">
                    <summary className="cursor-pointer text-brand">
                      {tr('Compare guidance')}
                    </summary>
                    <p className="text-low my-2 whitespace-pre-wrap">
                      {tr('Rejected ·')} {original?.content}
                    </p>
                    <p className="whitespace-pre-wrap">
                      {tr('Revision')} {r.depth} · {child.content}
                    </p>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
      {trials.length > 0 && (
        <div className="border-t border-border pt-3 space-y-2">
          <h3 className="text-high font-medium">
            {tr('Recent replay checks')}
          </h3>
          <p className="text-base text-low">
            {tr(
              'Local checks do not use the model budget. A pair counts from the first inference request. Up to two recovery attempts can reuse the same slot within 24 hours. Previous requests still count toward the limit and may incur provider charges.'
            )}
          </p>
          <div className="max-h-80 overflow-y-auto divide-y divide-border">
            {trials.map((t, index) => (
              <div key={index} className="py-2 space-y-1">
                <div className="flex gap-2 items-center flex-wrap">
                  <strong>{t.card}</strong>
                  {t.revision && (
                    <span className="text-base">
                      {tr('Revision')} {t.revision}
                    </span>
                  )}
                  <span
                    className={
                      t.outcome === 'loss' ? 'text-error' : 'text-brand'
                    }
                  >
                    {tr.status(t.outcome)}
                  </span>
                  <span className="text-base text-low">
                    {tr.status(t.stage)}
                  </span>
                  <span className="text-base ml-auto">
                    {t.budgeted ? tr('1 model pair') : tr('Local only')}
                  </span>
                </div>
                {t.test && (
                  <p className="font-mono text-base break-all">{t.test}</p>
                )}
                {t.reason && (
                  <p className="text-base text-low break-words">
                    {tr.status(t.reason)}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
