// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { ProjectReposDialog } from './ProjectReposDialog';

const { link, unlink, primary, details, hide, resolve, pick, inspect, create } =
  vi.hoisted(() => ({
    link: vi.fn(),
    unlink: vi.fn(),
    primary: vi.fn(),
    details: vi.fn(() => [] as unknown[]),
    hide: vi.fn(),
    resolve: vi.fn(),
    pick: vi.fn(),
    inspect: vi.fn().mockResolvedValue({ exists: true }),
    create: vi.fn(),
  }));
vi.mock('@/shared/lib/api', () => ({
  repoApi: {
    list: vi
      .fn()
      .mockResolvedValue([
        { id: 'r', name: 'fake', path: '/fake', default_target_branch: 'main' },
      ]),
    inspect,
  },
  projectsApi: {
    linkRepo: link,
    unlinkRepo: unlink,
    setPrimaryRepo: primary,
    listReposWithBranches: vi
      .fn()
      .mockResolvedValue({ repos: [], branches: {} }),
  },
}));
vi.mock('@/shared/hooks/useProjectRepoDetails', () => ({
  useProjectRepoDetails: () => ({ data: details() }),
  repoError: () => null,
}));
vi.mock('@/shared/integrations/electric/hooks', () => ({
  useShape: () => ({ data: [] }),
}));
vi.mock('./Verification', () => ({ VerificationSettings: () => null }));
vi.mock('@/shared/hooks/useProjectRepoDefaults', () => ({
  saveProjectRepoDefaults: vi.fn(),
}));
vi.mock('@vibe/ui/components/ConfirmDialog', () => ({
  ConfirmDialog: { show: vi.fn() },
}));
vi.mock('@vibe/ui/components/CreateRepoDialog', () => ({
  CreateRepoDialog: { show: create },
}));
vi.mock('@/shared/dialogs/settings/SettingsDialog', () => ({
  SettingsDialog: { show: vi.fn() },
}));
vi.mock('@/shared/dialogs/shared/FolderPickerDialog', () => ({
  FolderPickerDialog: { show: pick },
}));
vi.mock('@ebay/nice-modal-react', () => ({
  create: (component: unknown) => component,
  useModal: () => ({ visible: true, hide, resolve }),
  show: vi.fn(),
  remove: vi.fn(),
  hide: vi.fn(),
}));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

it('opens only one folder picker while a selection is pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const pending = Promise.withResolvers<string | null>();
  pick.mockReset().mockReturnValue(pending.promise);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ProjectReposDialog projectId="p" projectName="fake" />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    const browse = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'createProjectDialog.browse'
    )!;
    await act(async () => {
      browse.click();
      browse.click();
    });
    expect(pick).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });
    await vi.waitFor(() => expect(browse.disabled).toBe(false));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('opens only one create dialog while it is pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const pending = Promise.withResolvers<unknown>();
  create.mockReset().mockReturnValue(pending.promise);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ProjectReposDialog projectId="p" projectName="fake" />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    const button = [...document.querySelectorAll('button')].find(
      (el) => el.textContent === 'createProjectDialog.createNew'
    )!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('prevents overlapping unlink and primary changes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const repo = { id: 'r', name: 'fake', path: '/fake' };
  details.mockReturnValue([
    { repo, name: 'fake', branch: 'main', branches: ['main'], isGit: true },
    {
      repo: { ...repo, id: 'r2' },
      name: 'fake2',
      branch: 'main',
      branches: ['main'],
      isGit: true,
    },
  ]);
  const pending = Promise.withResolvers<void>();
  unlink.mockReset().mockReturnValue(pending.promise);
  primary.mockReset();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ProjectReposDialog projectId="p" projectName="fake" />
          </HotkeysProvider>
        </QueryClientProvider>
      )
    );
    const remove = document.querySelector<HTMLButtonElement>(
      '[aria-label="cardRepos.remove"]'
    )!;
    const makePrimary = document.querySelector<HTMLButtonElement>(
      '[aria-label="cardRepos.makePrimaryFor"]'
    )!;
    await act(async () => {
      remove.click();
      makePrimary.click();
    });
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(primary).not.toHaveBeenCalled();
    await act(async () => {
      pending.reject(new Error('unlink failed'));
      await pending.promise.catch(() => {});
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('unlink failed');
      expect(makePrimary.disabled).toBe(false);
    });
    primary.mockResolvedValueOnce(undefined);
    await act(async () => makePrimary.click());
    expect(primary).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    details.mockReturnValue([]);
    vi.unstubAllGlobals();
  }
});

it('locks during linking, shows a failure and permits retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const pending = Promise.withResolvers<unknown>();
  link.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({});
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <HotkeysProvider>
            <ProjectReposDialog projectId="p" projectName="fake" />
          </HotkeysProvider>
        </QueryClientProvider>
      );
    });
    await vi.waitFor(() =>
      expect(document.querySelector('input[type=checkbox]')).not.toBeNull()
    );
    const checkbox = document.querySelector<HTMLInputElement>(
      'input[type=checkbox]'
    )!;
    await act(async () => checkbox.click());
    expect(link).toHaveBeenCalledTimes(1);
    expect(checkbox.disabled).toBe(true);
    const done = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('projectRepos.done')
    )!;
    expect(done.disabled).toBe(true);
    expect(document.querySelector('button .lucide-x')).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    const overlay =
      document.querySelector('[role=dialog]')!.previousElementSibling!;
    await act(async () => {
      overlay.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, button: 0 })
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      checkbox.click();
    });
    expect(hide).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.reject(new Error('HTTP 500'));
      await pending.promise.catch(() => {});
    });
    await vi.waitFor(() => expect(checkbox.disabled).toBe(false));
    expect(document.body.textContent).toContain('HTTP 500');
    await act(async () => checkbox.click());
    await vi.waitFor(() => expect(link).toHaveBeenCalledTimes(2));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
