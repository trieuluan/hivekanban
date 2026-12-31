// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PluginDetail } from './PluginDetail';
const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('./pluginsApi', () => ({ pluginsApi: { updateSkill: update } }));
vi.mock('./PluginSections', () => ({
  PluginSections: ({ skills }: { skills: React.ReactNode }) => (
    <div>{skills}</div>
  ),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
vi.mock('@/shared/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' }),
  getResolvedTheme: () => 'light',
}));
vi.mock('@/shared/components/MarkdownPreview', () => ({
  MarkdownPreview: () => null,
}));
it('sends one skill update and permits retry after failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<void>();
  const notify = vi.fn();
  update.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
  try {
    await act(async () =>
      root.render(
        <PluginDetail
          plugin={
            {
              name: 'fake',
              source: 'skill-single',
              skills: [
                { name: 'skill', enabled: true, injection_mode: 'always' },
              ],
              mcp: [],
              unsupported: [],
              notes: [],
              secret_status: [],
            } as never
          }
          onChanged={vi.fn().mockResolvedValue(undefined)}
          notify={notify}
        />
      )
    );
    const off = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Off'
    )!;
    await act(async () => {
      off.click();
      off.click();
    });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('fixture failure'));
      await pending.promise.catch(() => {});
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', text: 'fixture failure' })
    );
    expect(off.disabled).toBe(false);
    await act(async () => off.click());
    expect(update).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
