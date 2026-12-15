import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import type { PlanRun } from '@/shared/hooks/usePlanRuns';
import { PlanRunControl } from './PlanRunControl';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: vi.fn(),
}));

function render(phase: PlanRun['phase'], registered = true, idle = true) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <PlanRunControl
        session="crew"
        issue="child"
        project="project"
        child
        idle={idle}
        reviewScope={0}
        run={{ phase, registered, revision: null }}
      />
    </QueryClientProvider>
  );
}
describe('isolated plan consent', () => {
  it('offers preview only on an idle registered target and never executes on mount', () => {
    for (const phase of ['awaiting_scope', 'planning'] as const) {
      expect(render(phase)).toContain('planRun.preview');
      expect(render(phase)).not.toContain('planRun.approve');
      expect(render(phase, true, false)).not.toContain('<button');
      expect(render(phase, false)).not.toContain('<button');
    }
  });
  it.each([
    'running',
    'verified',
    'failed',
    'interrupted',
    'plan_only',
  ] as const)('does not request a second approval for %s', (phase) => {
    const html = render(phase, phase !== 'plan_only');
    expect(html).toContain('planRun.' + phase);
    expect(html).not.toContain('<button');
  });
});
