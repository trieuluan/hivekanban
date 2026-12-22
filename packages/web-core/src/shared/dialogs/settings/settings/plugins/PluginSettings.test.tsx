import { describe, expect, it, vi } from 'vitest';
import { settingsPatch } from './PluginSettings';
vi.mock('./pluginsApi', () => ({ pluginsApi: {} }));
const voice = {
  key: 'voice',
  kind: 'text',
  label: 'Voice',
  min: null,
  max: null,
  default: '',
  dynamic: true,
  depends_on: 'provider',
  options: null,
  when: null,
};
describe('settings patches', () => {
  it('resets dependent fields only when the parent changes', () => {
    const fields = [
      voice,
      { ...voice, key: 'language', depends_on: 'region', default: 'en' },
    ];
    expect(settingsPatch(fields, 'provider', 'Local')).toEqual({
      provider: 'Local',
      voice: '',
    });
    expect(settingsPatch(fields, 'region', 'US')).toEqual({
      region: 'US',
      language: 'en',
    });
    expect(settingsPatch(fields, 'speed', 1.3)).toEqual({ speed: 1.3 });
  });
  it('keeps an explicit secret removal distinct from omission', () => {
    expect(settingsPatch([voice], 'token', null)).toEqual({ token: null });
  });
});
