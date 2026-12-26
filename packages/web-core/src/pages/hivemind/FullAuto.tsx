import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { replayCost, replayModels, type Snapshot } from './model';

const field =
  'rounded border border-border bg-secondary text-normal p-2 min-w-0 max-w-full';
export function FullAuto({
  project,
  data,
  send,
}: {
  project: string;
  data: Snapshot;
  send: (body: object) => void;
}) {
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
  const [remote, setRemote] = useState('');
  const [consent, setConsent] = useState(false);
  const models = useQuery({
    queryKey: ['hivemind', 'replay-models'],
    queryFn: replayModels,
    enabled: !current && route !== 'ollama',
    retry: false,
    staleTime: 60000,
  });
  const model =
    route === 'ollama'
      ? local
      : !models.error && !models.isFetching && models.data?.includes(remote)
        ? remote
        : '';
  const codex = route === 'codex';
  const jobs = data.automation.results.filter(
    (r) =>
      !r.reason &&
      data.changes.some((c) => c.project === project && r.id === c.id)
  );
  return (
    <section className="rounded border border-border bg-panel p-base space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="font-medium text-high">Controlled Full-auto</h2>
        {current && (
          <>
            <span className="text-brand">
              {current.route} · {current.model}
            </span>
            <button
              className={field + ' ml-auto'}
              onClick={() => {
                setConsent(false);
                send({ action: 'full_auto', project, config: null });
              }}
            >
              Stop Full-auto
            </button>
          </>
        )}
      </div>
      <p>
        Replay five distinct cards. Apply generated review skills and overlays
        with no lost passes or new blockers. Require a test win or five equally
        passing pairs within efficiency limits, with at least three wins of 5+
        points and an average gain of 5+ points. Revert after two consecutive
        verified failures on different cards using the same guidance and check.
      </p>
      <p className="text-sm text-low">
        Scripts, Captain prompts and custom instructions require review. Replay
        edits stay in Docker. After an automatic rejection, HiveMind can test up
        to two revised versions using the same five-pair daily budget. Rejecting
        a suggestion yourself ends that chain.
      </p>
      {current ? (
        <>
          <p>
            {current.used}/5 model pairs started in the last 24 hours ·{' '}
            {jobs.length} pending{' '}
            {jobs.length === 1 ? 'evaluation' : 'evaluations'}
          </p>
          <p className="text-sm text-low">
            {current.modelReview
              ? 'Model-written review steps · new cards only'
              : 'Local templates · stop and re-enable to switch to model review'}
            {current.modelReview && current.reviewSlot
              ? ' · Next analysis available ' +
                new Date(current.reviewSlot * 1000).toLocaleString()
              : ''}
          </p>
          {current.used >= 5 &&
            jobs.some(
              (j) => j.last !== 'running' && j.last !== 'interrupted'
            ) && (
              <p className="text-brand">
                Waiting for budget
                {current.nextSlot
                  ? ' · Next slot ' +
                    new Date(current.nextSlot * 1000).toLocaleString()
                  : ''}
              </p>
            )}
          {jobs.map((j) => (
            <p key={j.id}>
              {data.changes.find((c) => c.id === j.id)?.target} · {j.samples}/5
              scored · {j.wins} test {j.wins === 1 ? 'win' : 'wins'} ·{' '}
              {j.last === 'running'
                ? 'Running'
                : j.last === 'interrupted'
                  ? 'Interrupted · checking recovery eligibility'
                  : current.used >= 5
                    ? 'Queued'
                    : j.last
                      ? 'Last result · ' + j.last
                      : 'Waiting for matching tasks'}
            </p>
          ))}
          <p className="text-sm text-low">
            Stopping prevents further automatic requests and rollback. Active
            guidance stays available in History &amp; Rollback.
          </p>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Automatic replay engine"
              className={field}
              value={route}
              onChange={(e) => {
                setRoute(e.target.value);
                setRemote('');
                setConsent(false);
              }}
            >
              {local && <option value="ollama">Local Ollama · {local}</option>}
              <option value="hiverouter">HiveRouter · bounded agent</option>
              <option value="codex" disabled={!data.automation.cli}>
                HiveRouter · Codex CLI
                {!data.automation.cli ? ' (image required)' : ''}
              </option>
            </select>
            {route !== 'ollama' && (
              <select
                aria-label="Automatic replay model"
                className={field}
                value={remote}
                onChange={(e) => {
                  setRemote(e.target.value);
                  setConsent(false);
                }}
              >
                <option value="">
                  {models.isFetching ? 'Loading…' : 'Select a model'}
                </option>
                {models.data
                  ?.filter((m) => m !== 'auto' && !m.startsWith('auto/'))
                  .map((m) => (
                    <option key={m}>{m}</option>
                  ))}
              </select>
            )}
          </div>
          {route !== 'ollama' && (models.error || models.data === null) && (
            <div role="status" className="flex gap-2 items-center">
              {models.error?.message ??
                'HiveRouter is unavailable. Local learning still works.'}
              <button
                className={field}
                disabled={models.isFetching}
                onClick={() => void models.refetch()}
              >
                Refresh models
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
              Let the selected model analyze rejected guidance and compose
              conditional review steps. Test only on new cards.
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              Allow background replay of this project’s historical and future
              tasks, including pending suggestions and revisions of
              automatically rejected guidance. Send task titles, guidance and{' '}
              {codex
                ? 'selected files, local source dependencies, tests and shell output'
                : 'source excerpts'}{' '}
              to{' '}
              {route === 'ollama'
                ? 'local Ollama'
                : 'HiveRouter and its providers'}
              . Up to 5 pairs per 24 hours, {codex ? 80 : 10} calls per pair.{' '}
              {modelReview &&
                'Allow one additional analysis call per 24 hours using the rejected guidance and numeric replay results. '}
              {route !== 'ollama' &&
                'Providers may be external and charge for usage.'}
            </span>
          </label>
          <button
            className="rounded bg-brand text-white px-3 py-1.5 font-medium disabled:opacity-50"
            disabled={!consent || !model}
            onClick={() =>
              send({
                action: 'full_auto',
                project,
                config: { model, route, consent, model_review: modelReview },
              })
            }
          >
            Enable Full-auto
          </button>
        </>
      )}
      {reviews.length > 0 && (
        <div className="border-t border-border pt-3 space-y-2">
          <h3 className="text-high font-medium">Model analysis</h3>
          {reviews.map((r) => (
            <div className="space-y-1 break-words" key={r.parent}>
              <p>
                {data.changes.find((c) => c.id === r.parent)?.target} ·{' '}
                {r.model} ·{' '}
                {r.status === 'used' ? 'Analysis complete' : r.status}
              </p>
              {r.analysis &&
                (r.status === 'failed' ? (
                  <p className="text-error text-sm">{r.analysis}</p>
                ) : (
                  <details open={!/\d/.test(r.analysis)} className="text-sm">
                    <summary className="text-low cursor-pointer">
                      Model hypothesis · verify any numbers against the replay
                      scores
                    </summary>
                    <p>{r.analysis}</p>
                  </details>
                ))}
              {r.metrics && (
                <p className="text-sm text-low">
                  {r.metrics.tokens?.toLocaleString() ?? '—'} tokens ·{' '}
                  {r.metrics.usd === null
                    ? 'Cost unavailable'
                    : replayCost(r.metrics.usd, r.metrics.estimated)}{' '}
                  · {(r.metrics.ms / 1000).toFixed(1)} s
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      {revisions.length > 0 && (
        <div className="border-t border-border pt-3 space-y-2">
          <h3 className="text-high font-medium">Automatic refinements</h3>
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
                    ? 'Revision ' +
                      r.depth +
                      ' of 2 · ' +
                      r.strategy +
                      ' · ' +
                      child.state
                    : 'Stopped'}
                </p>
                {decision && <p className="text-brand">{decision}</p>}
                <p className="text-low text-sm">
                  Rejected version · {r.diagnosis}
                </p>
                {child && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-brand">
                      Compare guidance
                    </summary>
                    <p className="text-low my-2 whitespace-pre-wrap">
                      Rejected · {original?.content}
                    </p>
                    <p className="whitespace-pre-wrap">
                      Revision {r.depth} · {child.content}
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
          <h3 className="text-high font-medium">Recent replay checks</h3>
          <p className="text-sm text-low">
            Local checks do not use the model budget. A pair counts from the
            first inference request. Up to two recovery attempts can reuse the
            same slot within 24 hours. Previous requests still count toward the
            limit and may incur provider charges.
          </p>
          <div className="max-h-80 overflow-y-auto divide-y divide-border">
            {trials.map((t, index) => (
              <div key={index} className="py-2 space-y-1">
                <div className="flex gap-2 items-center flex-wrap">
                  <strong>{t.card}</strong>
                  {t.revision && (
                    <span className="text-sm">Revision {t.revision}</span>
                  )}
                  <span
                    className={
                      t.outcome === 'loss' ? 'text-error' : 'text-brand'
                    }
                  >
                    {t.outcome}
                  </span>
                  <span className="text-sm text-low">{t.stage}</span>
                  <span className="text-sm ml-auto">
                    {t.budgeted ? '1 model pair' : 'Local only'}
                  </span>
                </div>
                {t.test && (
                  <p className="font-mono text-sm break-all">{t.test}</p>
                )}
                {t.reason && (
                  <p className="text-sm text-low break-words">{t.reason}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
