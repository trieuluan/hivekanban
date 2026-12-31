// @vitest-environment jsdom
import { act, createContext, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { KanbanDiffDialog } from './KanbanDiffDialog';
vi.mock('@/shared/hooks/useDiffStream', () => ({
  useDiffStream: () => ({ diffs: [], isInitialized: true, error: null }),
}));
vi.mock('@/shared/hooks/ReviewProvider', () => ({
  ReviewProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/shared/hooks/useChangesView', () => ({
  ChangesViewContext: createContext(null),
}));
vi.mock('@/pages/workspaces/ChangesPanelContainer', () => ({
  ChangesPanelContainer: () => null,
}));
it('restores opener when closed but preserves focus moved elsewhere', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  function Fixture() {
    const [target, setTarget] = useState<{
      issueId: string;
      issueKey: string;
      issueTitle: string;
      workspaceId: string;
    } | null>(null);
    return (
      <>
        <button
          onClick={() =>
            setTarget({
              issueId: 'fake',
              issueKey: 'F-1',
              issueTitle: 'Fixture',
              workspaceId: 'fake',
            })
          }
        >
          Open
        </button>
        <KanbanDiffDialog
          target={target}
          onOpenChange={(open) => !open && setTarget(null)}
          onOpenWorkspace={() => {}}
        />
      </>
    );
  }
  try {
    await act(async () => root.render(<Fixture />));
    const opener = host.querySelector('button')!;
    opener.focus();
    await act(async () => opener.click());
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    );
    await vi.waitFor(() =>
      expect(document.querySelector('[role=dialog]')).toBeNull()
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    await act(async () => opener.click());
    const other = document.body.appendChild(document.createElement('button'));
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });
    other.focus();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.activeElement).toBe(other);
    other.remove();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
