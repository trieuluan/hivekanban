import { renderToStaticMarkup } from 'react-dom/server';
import {
  PluginSettings,
  settingsPatch,
  visibleGroups,
  type SettingsView,
} from './PluginSettings';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./PluginModels', () => ({
  PluginModels: () => <div data-model-slot />,
}));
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

it('renders only the active profile and its permitted child controls', () => {
  const profiles = {
    ...voice,
    key: 'profiles',
    kind: 'profiles',
    label: 'Connections',
    depends_on: null,
    option_field: 'voice',
    fields: [
      { ...voice, key: 'name', label: 'Profile name', dynamic: false },
      {
        ...voice,
        key: 'token',
        kind: 'secret',
        label: 'API key',
        dynamic: false,
      },
      {
        ...voice,
        key: 'instructions',
        label: 'Direction',
        dynamic: false,
        when: { style: 'Enabled' },
      },
      { ...voice, dynamic: false },
    ],
  };
  const initial: SettingsView = {
    schema: {
      fields: [profiles, voice],
      preview: null,
      ui: { fields: { voice: { hide_when: { provider: ['Custom'] } } } },
    },
    values: {
      provider: 'Custom',
      profiles: [
        { id: 'a', name: 'First', style: 'Disabled' },
        { id: 'b', name: 'Second', style: 'Enabled', voice: 'inactive voice' },
      ],
    },
    configured: ['profiles:a:token'],
  };
  const render = () =>
    renderToStaticMarkup(
      <PluginSettings name="example" initial={initial} enabled />
    );
  const html = render();
  expect(html).toContain('First');
  expect(html).toContain('Second');
  expect(html).not.toContain('inactive voice');
  expect(html).not.toContain('Direction');
  expect(html).toContain('••••••••');
  expect(html.match(/>Voice</g)).toHaveLength(1);
  initial.values.profiles = [{ id: 'a', name: 'First', style: 'Enabled' }];
  expect(render()).toContain('Direction');
});

it('prefers saved model paths and keeps unannotated legacy fields visible', () => {
  const initial: SettingsView = {
    schema: {
      fields: [
        {
          ...voice,
          key: 'path',
          label: 'Model file',
          dynamic: false,
          depends_on: null,
        },
      ],
      preview: null,
      ui: { fields: { path: { model_path: true } } },
    },
    configured: [],
    values: { path: '/user/model.onnx' },
  };
  const html = () =>
    renderToStaticMarkup(
      <PluginSettings initial={initial} enabled name="local" />
    );
  expect(html()).toContain('/user/model.onnx');
  initial.values.path = '';
  expect(html()).not.toContain('Model file');
  initial.schema.ui = undefined;
  expect(html()).toContain('Model file');
});

it('places managed models between provider and voice even without a manual path', () => {
  const initial: SettingsView = {
    schema: {
      fields: [
        {
          ...voice,
          key: 'provider',
          kind: 'select',
          label: 'Provider',
          options: ['Offline'],
          default: 'Offline',
          dynamic: false,
          depends_on: null,
        },
        voice,
      ],
      preview: null,
    },
    configured: [],
    values: { provider: 'Offline', voice: '' },
  };
  const html = renderToStaticMarkup(
    <PluginSettings initial={initial} enabled name="local" />
  );
  expect(html).toMatch(/>Provider<.*data-model-slot.*>Voice</);
  expect(html).not.toContain('manualFiles');
});
