# ADR-139 — Session image previews

**Status** Accepted

**Date** 2026-12-22

## Context

An executor can read a temporary image outside the worktree. For example, Antigravity stores extracted frames in a scratch directory under its native session ID. A successful tool result contains a path, and the CLI may delete the file before you open the conversation.

## Decision

Capture raster images from successful read, write, screenshot and image generation events in the shared normalised log pipeline. A bounded background queue handles unattended runs. Live and historical streams also attempt capture before sending each image event to the browser. Existing workspace and artifact routes continue to handle ordinary project files.

Accept absolute paths in the system temporary directory and selected CLI directories that match the recorded native session ID. Reject parent traversal and symlinks in those paths. Store snapshots under the HiveKanban session log directory using the execution ID and a digest of the path. Check workspace membership before serving a snapshot. Chat, Right Workbench and Lightbox use the same session URL.

## Consequences

The first successful capture for a path in an execution survives reconnects, restarts and source deletion. Each execution gets a separate snapshot. Older URLs without an execution ID can use a snapshot only when the path has a single match. Limits are 16 MiB per file, 256 MiB and 1,024 images per session. Removing the session logs removes its snapshots.

Replaying old logs can recover a preview while the original file still exists. If the CLI deleted the original before capture, the path alone cannot restore the image.
