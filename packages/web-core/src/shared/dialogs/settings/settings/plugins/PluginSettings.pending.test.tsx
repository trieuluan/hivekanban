// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PluginSettings } from './PluginSettings';

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('./pluginsApi', () => ({ pluginsApi: { saveSettings: save } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
vi.mock('./PluginModels', () => ({ PluginModels: () => null }));

it('does not save plugin settings twice and permits retry after failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<never>();
  const initial = {
    schema: {
      preview: null,
      fields: [
        {
          key: 'name',
          kind: 'text',
          label: 'Name',
          min: null,
          max: null,
          default: '',
          dynamic: false,
          depends_on: null,
          options: null,
          when: null,
        },
      ],
    },
    values: { name: 'old' },
    configured: [],
  };
  save
    .mockReset()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(initial);
  try {
    await act(async () =>
      root.render(<PluginSettings name="fixture" enabled initial={initial} />)
    );
    const input = document.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!.call(input, 'new');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.detail.saveSettings'
    )!;
    expect(button.disabled).toBe(false);
    await act(async () => {
      button.click();
      button.click();
    });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('fixture failed'));
      await pending.promise.catch(() => {});
    });
    expect(document.body.textContent).toContain('fixture failed');
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
