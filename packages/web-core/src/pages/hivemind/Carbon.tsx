import { useMind } from './useMind';
import { useState } from 'react';
import type { Run, Snapshot } from './model';

export function Activity({ runs }: { runs: Run[] }) {
  const tr = useMind();
  const series = new Map<string, number>();
  const fmt = new Intl.DateTimeFormat(tr.locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  for (const run of runs) {
    const date = new Date(run.time.replace(' ', 'T').replace(/(\d)$/, '$1Z'));
    if (!Number.isNaN(date.valueOf())) {
      const key = fmt.format(date);
      series.set(key, (series.get(key) ?? 0) + 1);
    }
  }
  if (!series.size) return null;
  const max = Math.max(...series.values());
  const values = Array.from(series.entries()).reverse();
  return (
    <section className="hm-card">
      <div className="hm-row">
        <h2>
          {tr('Crew runs')} · {runs.length}
        </h2>
        <small>
          {values[0][0]} — {values[values.length - 1][0]}
        </small>
      </div>
      <div className="carbon-history">
        {values.map(([date, count]) => (
          <i
            key={date}
            title={date + ' · ' + count}
            style={{ height: Math.max(2, (56 * count) / max) }}
          />
        ))}
      </div>
    </section>
  );
}

export function TestSummary({ runs }: { runs: Run[] }) {
  const tr = useMind();
  if (!runs.length) return null;
  return (
    <section className="hm-card carbon-tests">
      <div className="hm-row">
        {(['pass', 'fail', 'unknown'] as const).map((state) => (
          <span key={state}>
            {tr.status(state)}{' '}
            <strong>{runs.filter((r) => r.verdict === state).length}</strong>
          </span>
        ))}
      </div>
      <div className="carbon-history">
        {runs
          .slice(0, 60)
          .reverse()
          .map((r) => (
            <i
              key={r.id}
              data-state={r.verdict}
              title={
                r.card + ' · ' + tr.status(r.verdict) + ' · ' + tr.time(r.time)
              }
            />
          ))}
      </div>
    </section>
  );
}

export function Scope({
  data,
  send,
}: {
  data: Snapshot;
  send: (body: object) => void;
}) {
  const tr = useMind();
  const [selection, select] = useState<string[]>([]);
  const [sharing, share] = useState(false);
  const [model, route] = useState('');
  const repos = [
    ...new Map(data.repos.filter((r) => r.path).map((r) => [r.id, r])).values(),
  ];
  if (!repos.length) return null;
  const chosen = repos.filter((r) => selection.includes(r.id));
  return (
    <details className="hm-card">
      <summary>
        {tr('Trust scope')} · {repos.length}
      </summary>
      <div className="hm-stack">
        <p>
          {tr(
            'Allow local test scripts in isolated worktrees for these repositories, including future projects using them?'
          )}
        </p>
        <label>
          <input
            type="checkbox"
            checked={chosen.length === repos.length}
            onChange={(e) =>
              select(e.target.checked ? repos.map((r) => r.id) : [])
            }
          />{' '}
          {tr('All repositories')}
        </label>
        {repos.map((r) => (
          <label key={r.id}>
            <input
              type="checkbox"
              checked={selection.includes(r.id)}
              onChange={(e) =>
                select(
                  e.target.checked
                    ? [...selection, r.id]
                    : selection.filter((x) => x !== r.id)
                )
              }
            />{' '}
            {r.path}
          </label>
        ))}
        {data.keyReady && (
          <>
            <label>
              <input
                type="checkbox"
                checked={sharing}
                disabled={!data.feedbackReady}
                onChange={(e) => share(e.target.checked)}
              />{' '}
              {tr('Share verified outcomes for new projects')}
            </label>
            <label>
              {tr('Paid replay with source excerpts')}{' '}
              <select value={model} onChange={(e) => route(e.target.value)}>
                <option value="">{tr('No new permission')}</option>
                {data.policies?.map((name) => (
                  <option key={name} value={'auto/' + name}>
                    auto/{name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <p>{tr('Keep project exceptions and Git approvals.')}</p>
        <button
          className="hm-primary"
          disabled={!chosen.length}
          onClick={() =>
            send({
              action: 'trust',
              repos: chosen.map((r) => [r.id, r.path]),
              sharing,
              model: model || null,
            })
          }
        >
          {tr('Authorize selected repositories')} · {chosen.length}
        </button>
      </div>
    </details>
  );
}
