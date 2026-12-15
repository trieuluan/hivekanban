import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { planRunsKey, type PlanRun } from '@/shared/hooks/usePlanRuns';
import { activityKey } from './useRemediationActivity';

type Preview = {
  card: string;
  parent: string | null;
  expires: number;
  scope: string;
  archive: string;
  plan: string;
  target: {
    revision: string;
    image: string;
    postgres: string;
    migration: string;
    paths: string[];
  };
};
export function PlanRunControl({
  run,
  reviewScope,
  session,
  issue,
  project,
  idle,
  child,
}: {
  run: PlanRun;
  reviewScope: number;
  session: string;
  issue: string;
  project: string;
  idle: boolean;
  child: boolean;
}) {
  const { t } = useTranslation('common');
  const client = useQueryClient();

  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const request = useCallback(
    async (consent?: Preview) => {
      setBusy(true);
      setError('');
      setPreview(null);
      try {
        const res = await makeLocalApiRequest(
          '/api/sessions/' +
            encodeURIComponent(session) +
            '/remediation/plan-run',
          consent
            ? {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Hive-Owner-Confirm': 'isolated-test',
                },
                body: JSON.stringify({
                  scope: consent.scope,
                  expires: consent.expires,
                }),
              }
            : { cache: 'no-store' }
        );
        const result = await res.json();
        if (!res.ok || !result.success)
          throw new Error(result.message || t('planRun.unavailable'));
        if (!consent) setPreview(result.data);
      } catch (e) {
        setError(e instanceof Error ? e.message : t('planRun.unavailable'));
      } finally {
        setBusy(false);
        if (consent)
          for (const queryKey of [
            planRunsKey(project),
            activityKey(session),
            ['issue', issue],
          ])
            void client.invalidateQueries({ queryKey });
      }
    },
    [client, issue, project, session, t]
  );
  const allowed =
    idle && run.eligible && ['planning', 'awaiting_scope'].includes(run.phase);
  const seen = useRef(reviewScope);
  useEffect(() => {
    if (seen.current === reviewScope) return;
    seen.current = reviewScope;
    if (allowed && !busy) void request();
  }, [reviewScope, allowed, busy, request]);
  if (!run.eligible && (!child || run.phase !== 'plan_only')) return null;
  return (
    <section className="rounded border border-border p-2 text-sm text-normal">
      <div role="status">
        {t('planRun.' + run.phase)} {busy && t('planRun.busy')}
      </div>
      {error && (
        <div role="alert" className="text-error">
          {error}
        </div>
      )}
      {allowed && !preview && (
        <button
          type="button"
          className="text-brand underline"
          disabled={busy}
          onClick={() => void request()}
        >
          {t('planRun.preview')}
        </button>
      )}
      {allowed && preview && (
        <div className="max-h-64 overflow-auto break-words">
          <strong>
            {[preview.parent, preview.card].filter(Boolean).join(' → ')}
          </strong>
          <p>
            {t('planRun.description', { migration: preview.target.migration })}
          </p>
          <div className="break-all font-mono text-xs">
            Git {preview.target.revision}
            <br />
            Backend {preview.target.image}
            <br />
            PostgreSQL {preview.target.postgres}
            <br />
            Tar {preview.archive}
            <br />
            {preview.target.paths.join(', ')}
          </div>
          <button
            type="button"
            className="mr-3 text-brand underline"
            disabled={busy}
            onClick={() => void request(preview)}
          >
            {t(preview.plan === 'approved' ? 'planRun.run' : 'planRun.approve')}
          </button>
          <button type="button" onClick={() => setPreview(null)}>
            {t('planRun.cancel')}
          </button>
        </div>
      )}
    </section>
  );
}
