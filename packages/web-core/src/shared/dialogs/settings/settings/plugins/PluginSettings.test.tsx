import { renderToStaticMarkup } from 'react-dom/server';
import {
  PluginSettings,
  settingsPatch,
  visibleGroups,
  type SettingsView,
} from './PluginSettings';
import { describe, expect, it, vi } from 'vitest';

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

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
describe('schema presentation', () => {
  const schema: SettingsView['schema'] = {
    preview: null,
    fields: [
      {
        ...voice,
        key: 'rate',
        kind: 'number',
        min: 0,
        max: 2,
        default: 1,
        dynamic: false,
        depends_on: null,
      },
      {
        ...voice,
        key: 'credential',
        kind: 'secret',
        when: { provider: 'remote' },
        default: null,
        dynamic: false,
        depends_on: null,
      },
      voice,
    ],
  };
  function render(spec: SettingsView['schema']) {
    return renderToStaticMarkup(
      <PluginSettings
        name="fixture"
        enabled
        initial={{
          schema: spec,
          values: { rate: 1, provider: 'local' },
          configured: ['credential'],
        }}
      />
    );
  }
  it('keeps legacy inputs without presentation hints', () => {
    const html = render(schema);
    expect(html).toContain('type="number"');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('textarea');
  });
  it('omits empty groups and only renders declared fields', () => {
    const spec = {
      ...schema,
      ui: {
        fields: {
          credential: { group: 'Keys' },
          rate: { step: 0.1, group: 'Scale' },
          extra: { group: 'Extra' },
        },
      },
    };
    expect(
      visibleGroups(spec, { provider: 'remote' }).map(([name]) => name)
    ).toEqual(['Scale', 'Keys', '']);
    const html = render(spec);
    expect(html).toContain('type="range"');
    expect(html).not.toContain('Keys');
    expect(html).not.toContain('Extra');
  });
});
