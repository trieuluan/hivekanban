import { createFileRoute } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import { Operations } from '@/pages/operations/Operations';
const Orbit = lazy(() => import('@web/HiveWorldLauncher'));
export const Route = createFileRoute('/_app/operations/$screen')({
  validateSearch: (
    raw: Record<string, unknown>
  ): { id?: string; run?: string } => ({
    id: typeof raw.id === 'string' ? raw.id : undefined,
    run: typeof raw.run === 'string' ? raw.run : undefined,
  }),
  component: Page,
});
function Page() {
  const { screen } = Route.useParams();
  const { id, run } = Route.useSearch();
  if (screen === 'orbit')
    return (
      <Suspense fallback={<div>HiveWorld…</div>}>
        <Orbit projectId={id} demo={run === 'demo'} />
      </Suspense>
    );
  return (
    <Operations key={screen + ':' + id} screen={screen} id={id} run={run} />
  );
}
