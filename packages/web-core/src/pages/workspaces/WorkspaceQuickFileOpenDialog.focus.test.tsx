// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { WorkspaceQuickFileOpenDialog } from './WorkspaceQuickFileOpenDialog';

vi.mock('@/shared/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' }),
}));
vi.mock('@/shared/lib/theme', () => ({ getActualTheme: () => 'light' }));
vi.mock('@/shared/lib/fileTypeIcon', () => ({ getFileIcon: () => () => null }));
vi.mock('@/shared/lib/localApiTransport', () => ({
  makeLocalApiRequest: vi.fn(),
}));
vi.mock('@/shared/hooks/useWorkspaceRepo', () => ({
  useWorkspaceRepo: () => ({ repos: [] }),
}));
vi.mock('@/shared/stores/useWorkspaceDiffStore', () => ({
  useDiffs: () => [],
}));
vi.mock('@/shared/stores/useWorkbenchInspectorStore', () => ({
  openInWorkbench: vi.fn(),
}));

it('keeps the opener when the workspace changes while open', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(['workbench-folder-files', 'first'], []);
  client.setQueryData(['workbench-folder-files', 'second'], []);
  const host = document.body.appendChild(document.createElement('div'));
  const opener = document.body.appendChild(document.createElement('button'));
  const root = createRoot(host);
  function Fixture({ workspaceId }: { workspaceId: string }) {
    const [open, setOpen] = useState(true);
    return (
      <QueryClientProvider client={client}>
        <WorkspaceQuickFileOpenDialog
          workspaceId={workspaceId}
          open={open}
          onOpenChange={setOpen}
        />
      </QueryClientProvider>
    );
  }
  try {
    opener.focus();
    await act(async () => root.render(<Fixture workspaceId="first" />));
    await vi.waitFor(() =>
      expect(document.activeElement?.tagName).toBe('INPUT')
    );
    await act(async () => root.render(<Fixture workspaceId="second" />));
    expect(document.activeElement?.tagName).toBe('INPUT');
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  } finally {
    await act(async () => root.unmount());
    opener.remove();
    host.remove();
    client.clear();
    Element.prototype.scrollIntoView = scroll;
    vi.unstubAllGlobals();
  }
});

it('restores focus on dismissal but not on file actions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(['workbench-folder-files', 'fake'], ['fixture.txt']);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  function Fixture() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <WorkspaceQuickFileOpenDialog
          workspaceId="fake"
          open={open}
          onOpenChange={setOpen}
        />
      </>
    );
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Fixture />
        </QueryClientProvider>
      )
    );
    const opener = host.querySelector('button')!;
    for (const method of ['escape', 'backdrop']) {
      opener.focus();
      await act(async () => opener.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(document.activeElement?.tagName).toBe('INPUT');
      await act(async () => {
        if (method === 'escape')
          document.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
          );
        else document.querySelector<HTMLElement>('[role="dialog"]')!.click();
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(opener);
    }
    opener.focus();
    await act(async () => opener.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    const input = document.activeElement as HTMLElement;
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).not.toBe(opener);
    const chat = document.body.appendChild(document.createElement('textarea'));
    const focusChat = () => chat.focus();
    window.addEventListener('hivekanban:insert-chat-markdown', focusChat);
    try {
      opener.focus();
      await act(async () => opener.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      await act(async () =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            ctrlKey: true,
            bubbles: true,
          })
        )
      );
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(chat);
    } finally {
      window.removeEventListener('hivekanban:insert-chat-markdown', focusChat);
      chat.remove();
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    Element.prototype.scrollIntoView = scroll;
    vi.unstubAllGlobals();
  }
});
