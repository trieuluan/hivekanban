# ADR-060 — Workspace Git popover

**Status** Accepted

**Date** 2026-12-13

## Context

Opening the desktop Git tab displaced the active preview, diff or terminal.
The chat composer already showed change counts and the Workbench header
already had a branch button. Either surface may be hidden.

## Decision

One workspace provider owns the popover and its anchor. The composer button,
Workbench branch button and V G shortcut open the same controls. Opening Git
leaves the pane selection unchanged. Choosing a diff or artifact opens its
existing Workbench view. Switching workspaces dismisses the popover.

Keep repository operations in the existing Git panel and route each operation
by repository ID. Use the current revision approval state for both push buttons
and merge. The popover adds no new authorization path.

Show recent artifacts and let the active chat supply its own draft attachments
and upload handler. Workspace information groups the session IDs, preview
controls and notes. Flush pending note edits on unmount.

## Consequences

Desktop has no Git tab mode. The separate mobile navigation keeps its Git
screen. Direct folders retain their file explorer and task completion flow.
