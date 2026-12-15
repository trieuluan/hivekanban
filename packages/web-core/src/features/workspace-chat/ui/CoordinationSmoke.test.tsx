import { it, expect } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { RemediationActivity } from './RemediationActivity';
it('renders the active prerequisite without an execution grant', async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'vi', resources: { vi: { translation: {} } } });
  const state = {
    runs: 1,
    measured: 1,
    cost: null,
    input: null,
    output: null,
    history: [],
    dependencies: {
      children: [
        {
          card: 'TEST-2',
          status: 'In Progress',
          terminal: false,
          plan_status: 'awaiting_approval',
        },
      ],
    },
    items: [
      {
        code: 'setup',
        kind: 'EXTERNAL_LIMIT',
        baseline: '',
        evidence: 'Runtime version mismatch',
        decision: '',
        version: 1,
        attempts: 1,
        limit: 0,
        waiting: false,
        grant_once: true,
        paused: false,
        strategy: 'preflight_blocked',
      },
    ],
  };
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <RemediationActivity state={state} id="local" />
      </I18nextProvider>
    </QueryClientProvider>
  );
  expect(html).toContain('TEST-2 · Chờ duyệt kế hoạch');
});
