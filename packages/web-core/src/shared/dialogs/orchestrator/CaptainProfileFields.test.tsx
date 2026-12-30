import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseCodingAgent } from 'shared/types';
import { CaptainProfileFields } from './CaptainProfileFields';

const route = vi.hoisted(() => ({
  isRouted: true,
  available: true,
  isLoading: false,
  defaultPlannerCombo: 'auto/planner',
}));
vi.mock('@/shared/lib/hiveRouterRouting', () => ({
  useHiveRouterRouting: () => route,
}));
vi.mock('@/shared/components/AgentIcon', () => ({ getAgentName: String }));
vi.mock('@/shared/hooks/useUserSystem', () => ({
  useUserSystem: () => ({
    profiles: {
      CLAUDE_CODE: {
        DEFAULT: { CLAUDE_CODE: { model: 'default' } },
        CUSTOM: { CLAUDE_CODE: { model: 'opus' } },
      },
    },
  }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { model?: string; combo?: string }) =>
      [key, args?.model ?? args?.combo].join(' '),
  }),
}));

function render(variant = 'DEFAULT', showRouting = true) {
  return renderToStaticMarkup(
    <CaptainProfileFields
      value={{ executor: BaseCodingAgent.CLAUDE_CODE, variant }}
      variants={['CUSTOM']}
      onChange={vi.fn()}
      showRouting={showRouting}
    />
  );
}

describe('Captain routing preview', () => {
  beforeEach(() => {
    route.isRouted = true;
    route.available = true;
    route.isLoading = false;
    route.defaultPlannerCombo = 'auto/planner';
  });

  it('uses the live Planner combo unless the profile specifies a model', () => {
    expect(render()).toContain('routingPlanner auto/planner');
    expect(render('CUSTOM')).toContain('routingPinned opus');
    expect(render('CUSTOM')).not.toContain('auto/planner');
  });
  it('hides routing outside launch, for missing profiles and for direct CLI runs', () => {
    expect(render('DEFAULT', false)).not.toContain('HiveRouter');
    expect(render('MISSING')).not.toContain('HiveRouter');
    route.isRouted = false;
    expect(render()).not.toContain('HiveRouter');
  });
  it('distinguishes a missing combo from a router outage', () => {
    route.defaultPlannerCombo = '';
    expect(render()).toContain('routingDefault');
    route.available = false;
    expect(render()).toContain('routingUnavailable');
    route.isLoading = true;
    expect(render()).toContain('routingChecking');
  });
});
