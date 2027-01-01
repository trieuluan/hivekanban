# ADR 175 — Recover abandoned crew commands on macOS

Status — Accepted

Date — 2027-01-01

## Context

After a cancelled QA run on HIVE-110, a shell kept polling a deleted log. Each iteration spawned a new sleep process. Stopping the child alone would leave the workspace blocked. A user terminal or a sleeping agent might also keep a workspace open.

## Decision

Use the execution lease from ADR-172 for disposable helpers. On macOS, check for escaped log waits after a coding execution reaches a terminal state and its scratch directory disappears. Never infer completion from inactivity or elapsed time.

Match a non-interactive orphan group against the recorded Codex command, launch time and repository directory for a single completed run. Require a same-user group leader adopted by init, null input and separate output pipes. Allow only a direct sleep child. Skip pinned workspaces and workspaces with running executions.

For finished cards, show a redacted summary and offer a separate stop confirmation. Bind a single-use random ticket to the workspace and process snapshot for 90 seconds. Recheck eligibility and identity before sending SIGTERM to the group. Refresh the cleanup preview without deleting files or retrying with SIGKILL.

## Consequences

A missing log, unsupported platform or uncertain ownership leaves the holder in place. Automatic recovery only covers recognized loops polling disposable logs. Existing user terminals, previews and other services keep their lifetimes. Workspace deletion retains its own checks.
