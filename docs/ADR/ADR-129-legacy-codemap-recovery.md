# Explicit recovery of disconnected CodeMap MCP groups

Status — Accepted

Date — 2026-12-20

## Context

CodeMap stdio servers started before ADR-127 can retain a finished worktree after their client exits. ADR-124 requires independent evidence before signalling a process.

## Decision

On macOS, Resources and the finished workspace dialog share an inventory of CodeMap npm/node pairs. Allow explicit recovery only for a private same-user orphan group in a managed workspace repo. Both members must share disconnected input and output pipes. Match the launch time to exactly one completed execution in this workspace and allow a 30-second shutdown grace period. Keep protected, pinned, running and unfinished workspaces locked.

Confirmation submits short-lived, single-use server tickets. Recheck workspace, execution, group membership, process start times and pipe identifiers before sending SIGTERM. Report groups that did not exit as skipped. Never escalate to SIGKILL. Background cleanup cannot use this action.

## Consequences

Process inspection is a snapshot. The final check narrows the race before signalling without eliminating it. Other platforms and unrecognized launchers cannot use this recovery path. Workspace deletion still requires its own preview, confirmation and final checks.
