# ADR-060 — Workspace Git popover

**Status** Accepted

**Date** 2026-12-13

## Context

Opening the desktop Git tab displaced the active preview, diff or terminal.
The chat composer already showed change counts and the Workbench header
already had a branch button. Either surface may be hidden.

## Decision

One workspace provider owns the Changes & Sources surface. On Git workspaces:
- When the Right Workbench is closed, it renders as a Codex-style floating
  island in the top-right lane of the chat canvas (without overlapping messages
  or showing a bottom approval bar in the composer).
- When the Right Workbench is open, the floating island hides completely from
  chat so the conversation retains 100% of its column width; the topbar Git
  button, Workbench header `gitPill` button, and `V G` shortcut open a
  temporary top-right popover instead.
- Opening Git leaves the pane selection unchanged. Choosing a diff or artifact
  opens its existing Workbench view. Switching workspaces resets local notes
  state and dismisses any temporary popover.

Keep repository operations in the existing Git panel (with a compact `codex`
presentation variant for desktop) and route each operation by repository ID. Use
the current revision approval state for both push buttons and merge. The surface
adds no new authorization path.

Show recent artifacts in `Sources` and let the active chat supply its own draft
attachments and upload `+` trigger. Workspace information (`Ghi chú`) groups the
session IDs, preview controls, and compact notes. Flush pending note edits on
unmount.

## Consequences

Desktop has no Git tab mode. The separate mobile navigation keeps its Git
screen. Direct folders retain their file explorer and task completion flow.
