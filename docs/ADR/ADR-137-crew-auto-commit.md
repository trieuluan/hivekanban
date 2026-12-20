# ADR-137 — Local commits after Crew implementation

**Status** Accepted. Supersedes the server commit opt-in in ADR-118.

**Date** 2026-12-20

## Context

The CLI reminder depended on the executor and its access to Git metadata. A workspace can serve both planning and implementation turns.

## Decision

Settings → General → Auto Commit defaults to enabled for new and existing configurations. After a successful Crew coding turn, the server checks the current action, plan gate, workspace and branch. Approval explicitly selects the implementation profile so an implicit default cannot inherit Plan. Exclude Captain, planning, reviews, scripts, ephemeral workspaces and managed stages other than implementation.

Project verification checks pending changes using a temporary Git index. After successful checks, the server commits and compares the resulting trees with the verified trees before recording a clean revision. The legacy CLI reminder still requires the environment opt-in and both settings.

## Consequences

The server stages all pending changes in each eligible worktree, including untracked files and edits already present. Keep unrelated edits elsewhere. Each repository commits independently. Push and merge remain separate. With Auto Commit off, verification that requires a clean revision still needs a manual commit and another check.
