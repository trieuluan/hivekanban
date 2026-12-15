import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CaptainDecisions } from './CaptainDecisions';
import { RemediationActivity } from './RemediationActivity';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'vi' } }),
}));
vi.mock('./useRemediationActivity', () => ({
  useDecisionEvents: () => undefined,
}));
vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: vi.fn(),
}));
vi.mock('@/shared/hooks/useCaptainInbox', () => ({
  useCaptainInbox: () => ({
    data: ['owner_pause', 'legacy_assignment'].map((reason, id) => ({
      id,
      simple_id: 'T-' + id,
      finding: { reason },
    })),
  }),
}));

describe('Execution history and holds', () => {
  it('shows migration and owner holds separately with the current profile warning', () => {
    const html = renderToStaticMarkup(<CaptainDecisions id="s" />);
    expect(html).toContain('Owner đã tạm dừng');
    expect(html).toContain('Phạm vi cũ');
    expect(html).toContain('profile hiện tại');
    expect(html.match(/<button/g)).toHaveLength(2);
  });
  it('renders archived evidence without a replay button', () => {
    const html = renderToStaticMarkup(
      <RemediationActivity
        id="s"
        state={{
          issue: 'test',
          items: [],
          evidence: [
            {
              run: 'r',
              revision: '1234567890abcd',
              result: 'verified',
              recorded_at: 10,
            },
          ],
        }}
      />
    );
    expect(html).toContain('1234567890');
    expect(html).toContain('verified');
    expect(html).not.toContain('<button');
  });
});
