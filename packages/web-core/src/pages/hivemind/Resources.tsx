import { useQuery } from '@tanstack/react-query';
import { hiveQuery } from './model';
import { useMind } from './useMind';
import './hivemind.css';

export function Resources({ openRouting }: { openRouting: () => void }) {
  const tr = useMind();
  const { data, isError } = useQuery({ ...hiveQuery, refetchInterval: 15000 });
  if (!data)
    return (
      <p className="p-6" role="status">
        {tr(isError ? 'Offline' : 'Loading…')}
      </p>
    );
  const selected = localStorage.getItem('hivemind:lastProject');
  const projects = [...data.projects].sort(
    (a, b) => Number(b.id === selected) - Number(a.id === selected)
  );
  const waiting = projects.filter((p) => p.waiting).length;
  return (
    <div className="hm h-full">
      <div className="hm-body">
        <div className="hm-stack">
          <section className="hm-card hm-hero">
            <div>
              <small>● HiveRouter　/　HiveMind</small>
              <h2>{tr('Background resources')}</h2>
              <p>
                {waiting
                  ? tr('Waiting for fresh quota') + ' · ' + waiting
                  : tr('Captain and Crew take priority.')}
              </p>
              <div className="hm-tags">
                <button className="hm-primary" onClick={openRouting}>
                  {tr('Agent routing')} →
                </button>
                <a className="hm-link" href="/hivemind">
                  HiveMind →
                </a>
              </div>
            </div>
          </section>
          <section className="hm-card hm-stack">
            <div className="hm-row">
              <h2>{tr('Verified feedback')}</h2>
              <span>
                {tr(data.routerReady && !isError ? 'Connected' : 'Offline')}
              </span>
            </div>
            {projects.map((p) => {
              const job = data.automation.settings.find(
                (s) => s.project === p.id
              );
              return (
                <div className="hm-row border-t pt-3" key={p.id}>
                  <div>
                    <strong>{p.name}</strong>
                    <p>
                      {p.waiting
                        ? tr(p.waiting)
                        : (job?.model ?? tr('No paid replay'))}
                    </p>
                  </div>
                  {job?.limit && (
                    <span>
                      {tr('Pairs in 24h')} · {job.used} / {job.limit}
                    </span>
                  )}
                  <div>
                    <strong>
                      {p.feedbackSent ?? 0} {tr('Sent')}
                    </strong>
                    <p>
                      {tr('Pending feedback')} · {p.feedbackPending ?? 0}
                    </p>
                  </div>
                </div>
              );
            })}
          </section>
        </div>
      </div>
    </div>
  );
}
