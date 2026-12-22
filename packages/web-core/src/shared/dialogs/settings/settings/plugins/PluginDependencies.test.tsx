import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import type { DependencyStatus } from 'shared/types';
import { PluginDependencies } from './PluginDependencies';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./pluginsApi', () => ({ pluginsApi: {} }));

const shared: DependencyStatus = {
  dependency: {
    kind: 'mcp',
    name: 'tool',
    provider: 'owner',
    version: '^1',
    optional: false,
    aliases: [],
  },
  installed_version: '1.1.0',
  roles: ['captain'],
  boards: ['board-1'],
  clis: [],
  status: 'ready',
  on_demand: true,
};
const render = (rows: DependencyStatus[] | undefined | null, needed = true) =>
  renderToStaticMarkup(
    <PluginDependencies
      check={{ needed, rows, retry: vi.fn(), blocked: false }}
    />
  );

describe('Plugin dependencies', () => {
  it('keeps legacy plugin views unchanged', () =>
    expect(render(undefined, false)).toBe(''));
  it('shows owner and scope for shared tools', () => {
    const html = render([shared]);
    for (const field of [
      'owner',
      'captain',
      'board-1',
      'onDemand',
      'reused',
      '1.1.0',
    ])
      expect(html).toContain(field);
  });
  it('distinguishes optional and unavailable dependencies', () => {
    expect(
      render([
        {
          ...shared,
          status: 'missing',
          dependency: { ...shared.dependency, optional: true },
        },
      ])
    ).toContain('deps.optional');
    expect(render([{ ...shared, status: 'credentials' }])).toContain(
      'deps.credentials'
    );
    expect(render(undefined)).toContain('deps.checking');
    expect(render(null)).toContain('deps.error');
  });
});
