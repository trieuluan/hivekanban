export interface WorkspaceChangesSurfaceInput {
  hasGit: boolean;
  isWorkbenchOpen: boolean;
  isUserCollapsed: boolean;
  isPopoverForWorkspace: boolean;
}

export interface WorkspaceChangesSurfaceState {
  showFloatingIsland: boolean;
  popoverOpen: boolean;
}

export function deriveWorkspaceChangesSurfaceState({
  hasGit,
  isWorkbenchOpen,
  isUserCollapsed,
  isPopoverForWorkspace,
}: WorkspaceChangesSurfaceInput): WorkspaceChangesSurfaceState {
  return {
    showFloatingIsland: hasGit && !isWorkbenchOpen && !isUserCollapsed,
    popoverOpen: isPopoverForWorkspace && (isWorkbenchOpen || !hasGit),
  };
}

export function shouldRenderBottomComposerChangesButton({
  hasGit,
  contextWorkspaceId,
  composerWorkspaceId,
}: {
  hasGit?: boolean;
  contextWorkspaceId?: string;
  composerWorkspaceId?: string;
}): boolean {
  return Boolean(
    hasGit &&
      contextWorkspaceId &&
      composerWorkspaceId &&
      contextWorkspaceId === composerWorkspaceId
  );
}
