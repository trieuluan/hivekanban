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

it('keeps optional missing MCPs installable without blocking the plugin', () => {
  const rows = [
    {
      ...shared,
      status: 'missing',
      installed_version: null,
      dependency: {
        ...shared.dependency,
        optional: true,
        provider: null,
        name: 'elevenlabs',
      },
    },
  ];
  const html = renderToStaticMarkup(
    <PluginDependencies
      check={{ needed: true, blocked: false, rows, retry: vi.fn() }}
      onAdd={vi.fn()}
    />
  );
  expect(html).toContain('deps.satisfied');
  expect(html).toContain('deps.direct');
  expect(html).toContain('deps.add');
  expect(html).not.toContain('deps.pending');
});

it('links one required system action to the dialog footer and shows the pending state', () => {
  const rows = [
    {
      ...shared,
      status: 'missing',
      installed_version: null,
      dependency: {
        ...shared.dependency,
        kind: 'system' as const,
        name: 'ffmpeg',
        provider: null,
      },
    },
  ];
  const html = renderToStaticMarkup(
    <PluginDependencies
      check={{ needed: true, blocked: true, rows, retry: vi.fn() }}
      footerId="install-required"
    />
  );
  expect(html).toContain('deps.pending');
  expect(html).toContain('id="install-required"');
  expect(html).not.toContain('deps.satisfied');
});
