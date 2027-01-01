// @vitest-environment jsdom
import NiceModal from '@ebay/nice-modal-react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { HotkeysProvider } from 'react-hotkeys-hook';
import { expect, it, vi } from 'vitest';
import { DeleteRemoteProjectDialog } from './DeleteRemoteProjectDialog';

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/shared/lib/api', () => ({ projectDeletionApi: api }));
vi.mock('@/shared/lib/electric/collections', () => ({
  refreshShapeSource: vi.fn(async () => {}),
}));

const workspace = (id: string, kept: string | null) => ({
  id,
  card: id,
  branch: id,
  running: false,
  kept,
  git: kept ? null : 'merged',
  uncommitted_files: 0,
});

it('sends only confirmed ids and reopens unticked', async () => {
  api.preview.mockResolvedValue({
    child_board_count: 0,
    workspaces: [workspace('a', null), workspace('b', 'pinned')],
  });
  api.delete.mockResolvedValue({ project_deleted: true, results: [] });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(
    document.body.appendChild(document.createElement('div'))
  );
  await act(async () =>
    root.render(
      <HotkeysProvider>
        <NiceModal.Provider />
      </HotkeysProvider>
    )
  );
  const open = () =>
    act(async () => {
      void DeleteRemoteProjectDialog.show({ projectId: 'p', projectName: 'P' });
    });
  const box = () => document.querySelector<HTMLElement>('[role=checkbox]')!;
  const tick = () => act(async () => box().click());
  const press = (name: RegExp) =>
    act(async () =>
      [...document.querySelectorAll('button')]
        .find((button) => name.test(button.textContent ?? ''))!
        .click()
    );

  await open();
  expect(box().getAttribute('aria-checked')).toBe('false');
  await tick();
  await press(/cancel/);
  await open();
  expect(box().getAttribute('aria-checked')).toBe('false');

  await press(/\.confirm$/);
  expect(api.delete).toHaveBeenLastCalledWith('p', { workspace_ids: [] });

  await open();
  await tick();
  await press(/confirmWorkspaces/);
  expect(api.delete).toHaveBeenLastCalledWith('p', { workspace_ids: ['a'] });
  // A child board added after opening: blocked state, no technical message.
  await open();
  api.delete.mockResolvedValue({
    project_deleted: false,
    error: 'Conflict payload',
    results: [],
  });
  api.preview.mockResolvedValue({ child_board_count: 1, workspaces: [] });
  await press(/\.confirm$/);
  expect(document.body.textContent).toContain('hasChildren');
  expect(document.body.textContent).not.toContain('failed');
  await act(async () => root.unmount());
});
