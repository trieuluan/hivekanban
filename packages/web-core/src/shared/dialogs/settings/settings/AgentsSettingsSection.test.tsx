// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { AgentsSettingsSection } from './AgentsSettingsSection';

vi.mock('@/shared/components/AgentIcon', () => ({
  AgentIcon: () => null,
  getAgentName: (id: string) => id,
}));
vi.mock('./SettingsDirtyContext', () => ({
  useSettingsDirty: () => ({ setDirty: vi.fn() }),
}));

const machine = vi.hoisted(() => ({
  queryScopeKey: ['test'],
  loadProfiles: vi.fn(),
  saveProfiles: vi.fn(),
}));
vi.mock('./SettingsHostContext', () => ({
  useSettingsMachineClient: () => machine,
}));
vi.mock('@/shared/hooks/useUserSystem', () => ({ useUserSystem: () => ({}) }));
vi.mock('@/shared/lib/api', () => ({
  configApi: { getCliStatuses: async () => [] },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./ExecutorConfigForm', () => ({
  ExecutorConfigForm: ({ value }: { value: { model: string } }) => (
    <output>{value.model}</output>
  ),
}));

const profiles = (variant: string) => ({
  content: JSON.stringify({
    executors: {
      ANTIGRAVITY: {
        [variant]: { ANTIGRAVITY: { model: 'gemini-4-carbon-medium' } },
      },
    },
  }),
  path: 'profiles.json',
});

it.each(['CAPTAIN', 'DEFAULT'])(
  'only opens an existing CAPTAIN profile after refreshing cached names (server has %s)',
  async (variant) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const client = new QueryClient();
    client.setQueryData(['profiles', 'test'], profiles('Captain'));
    const el = document.createElement('div');
    const root = createRoot(el);
    let resolve!: (result: ReturnType<typeof profiles>) => void;
    const pending = new Promise<ReturnType<typeof profiles>>((done) => {
      resolve = done;
    });
    machine.loadProfiles.mockReturnValueOnce(pending);
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <AgentsSettingsSection
              initialState={{ executor: 'ANTIGRAVITY', variant: 'CAPTAIN' }}
            />
          </QueryClientProvider>
        )
      );
      expect(el.querySelector('output')).toBeNull();
      await act(async () => {
        resolve(profiles(variant));
        await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      });
      if (variant === 'CAPTAIN') {
        expect(el.querySelector('output')?.textContent).toBe(
          'gemini-4-carbon-medium'
        );
      } else {
        expect(el.querySelector('output')).toBeNull();
        expect(el.querySelector('[role=alert]')?.textContent).toContain(
          'CAPTAIN'
        );
      }
      expect(machine.saveProfiles).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      client.clear();
      vi.unstubAllGlobals();
    }
  }
);
