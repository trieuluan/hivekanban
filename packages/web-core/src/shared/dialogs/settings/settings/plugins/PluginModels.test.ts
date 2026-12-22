import { describe, it, expect } from 'vitest';
import { showModel } from './PluginModels';

describe('model controls', () => {
  const spec = {
    id: 'local',
    label: 'Local',
    version: '1',
    when: { provider: 'offline' },
  };
  it('shows only resources for the selected provider', () => {
    expect(showModel({ spec }, { provider: 'offline' })).toBe(true);
    expect(showModel({ spec }, { provider: 'cloud' })).toBe(false);
    expect(showModel({ spec: { ...spec, when: {} } }, {})).toBe(true);
  });
  it('keeps cancellation and failure visible when switching providers', () => {
    for (const stage of ['runtime', 'download', 'verify', 'cancel', 'failed'])
      expect(showModel({ spec, stage }, { provider: 'cloud' })).toBe(true);
  });
});
