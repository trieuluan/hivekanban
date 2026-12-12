import { describe, expect, it } from 'vitest';
import {
  deriveWorkspaceChangesSurfaceState,
  shouldRenderBottomComposerChangesButton,
} from './workspaceChangesSurface';

describe('deriveWorkspaceChangesSurfaceState', () => {
  it('shows the Codex floating island by default on Git workspaces when Workbench is closed', () => {
    expect(
      deriveWorkspaceChangesSurfaceState({
        hasGit: true,
        isWorkbenchOpen: false,
        isUserCollapsed: false,
        isPopoverForWorkspace: false,
      })
    ).toEqual({
      showFloatingIsland: true,
      popoverOpen: false,
    });
  });

  it('hides the floating island completely when Right Workbench opens and uses temporary popover on demand', () => {
    expect(
      deriveWorkspaceChangesSurfaceState({
        hasGit: true,
        isWorkbenchOpen: true,
        isUserCollapsed: false,
        isPopoverForWorkspace: false,
      })
    ).toEqual({
      showFloatingIsland: false,
      popoverOpen: false,
    });

    expect(
      deriveWorkspaceChangesSurfaceState({
        hasGit: true,
        isWorkbenchOpen: true,
        isUserCollapsed: false,
        isPopoverForWorkspace: true,
      })
    ).toEqual({
      showFloatingIsland: false,
      popoverOpen: true,
    });
  });

  it('respects user collapse in chat-only mode and suppresses stale popover', () => {
    expect(
      deriveWorkspaceChangesSurfaceState({
        hasGit: true,
        isWorkbenchOpen: false,
        isUserCollapsed: true,
        isPopoverForWorkspace: true,
      })
    ).toEqual({
      showFloatingIsland: false,
      popoverOpen: false,
    });
  });

  it('never renders a floating island for Direct Folder workspaces', () => {
    expect(
      deriveWorkspaceChangesSurfaceState({
        hasGit: false,
        isWorkbenchOpen: false,
        isUserCollapsed: false,
        isPopoverForWorkspace: false,
      })
    ).toEqual({
      showFloatingIsland: false,
      popoverOpen: false,
    });

    expect(
      deriveWorkspaceChangesSurfaceState({
        hasGit: false,
        isWorkbenchOpen: false,
        isUserCollapsed: false,
        isPopoverForWorkspace: true,
      })
    ).toEqual({
      showFloatingIsland: false,
      popoverOpen: true,
    });
  });
});

describe('shouldRenderBottomComposerChangesButton', () => {
  it('suppresses the old bottom approval bar on active Git workspaces while preserving Direct Folder fallback', () => {
    expect(
      shouldRenderBottomComposerChangesButton({
        hasGit: true,
        contextWorkspaceId: 'ws-1',
        composerWorkspaceId: 'ws-1',
      })
    ).toBe(true);

    expect(
      shouldRenderBottomComposerChangesButton({
        hasGit: false,
        contextWorkspaceId: 'ws-1',
        composerWorkspaceId: 'ws-1',
      })
    ).toBe(false);

    expect(
      shouldRenderBottomComposerChangesButton({
        hasGit: true,
        contextWorkspaceId: 'ws-1',
        composerWorkspaceId: 'ws-2',
      })
    ).toBe(false);
  });
});
