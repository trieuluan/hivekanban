// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PluginScopeEditor } from './PluginScopeEditor';

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('./pluginsApi', () => ({ pluginsApi: { updateSkill: update } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/hooks/useProjects', () => ({
  useProjects: () => ({ projects: [] }),
}));
vi.mock('@vibe/ui/components/Popover', () => ({
  Popover: ({
    children,
    onOpenChange,
  }: {
    children: React.ReactNode;
    onOpenChange: (open: boolean) => void;
  }) => (
    <div
      onClick={(event) => {
        if (
          (event.target as HTMLElement).closest(
            '[aria-label="settings.plugins.detail.editScope"]'
          )
        )
          onOpenChange(true);
      }}
    >
      {children}
    </div>
  ),
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => children,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock('@vibe/ui/components/Switch', () => ({
  Switch: ({
    checked,
    onCheckedChange,
  }: {
    checked: boolean;
    onCheckedChange: (value: boolean) => void;
  }) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onCheckedChange(!checked);
      }}
    >
      switch
    </button>
  ),
}));

it('does not save the same plugin scope twice while pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const pending = Promise.withResolvers<void>();
  const notify = vi.fn();
  update.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
  try {
    await act(async () =>
      root.render(
        <PluginScopeEditor
          plugin={
            {
              name: 'fixture',
              skills: [
                { name: 'skill', roles: ['crew'], boards: [], enabled: true },
              ],
              mcp: [],
            } as never
          }
          onChanged={vi.fn().mockResolvedValue(undefined)}
          notify={notify}
        />
      )
    );
    const switchButton = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'switch'
    )!;
    await act(async () => switchButton.click());
    const apply = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'settings.plugins.detail.applyScope'
    )!;
    expect(apply.disabled).toBe(false);
    await act(async () => {
      apply.click();
      apply.click();
    });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('fixture failed'));
      await pending.promise.catch(() => {});
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', text: 'fixture failed' })
    );
    expect(apply.disabled).toBe(false);
    await act(async () => apply.click());
    expect(update).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
