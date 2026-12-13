# ADR-064 Crew verification before review

**Status** Accepted
**Date** 2026-12-13

## Context

A successful CLI exit does not establish that changes compile. Crew sessions can use several executors and the board can receive status updates independently through the UI and MCP.

## Decision

Enable verification per trusted project in the repository dialog under **Hooks & Xác minh**. The default is off. The local database stores the selected presets, timeout, retry budget and execution reports. No plugin hooks run.

When a linked Crew turn succeeds and has no queued input, the local container performs its usual commit and keeps the execution running while checks run. Each clean Git worktree is compared with the merge base of its target branch. Selected Rust, web and Python rules run once per matching repository at its root. The first failure stops the sequence. Up to two executions may verify concurrently. The default timeout is 120 seconds per command.

A failed check can start a follow-up using the same executor. Stop on repeated diagnostics, unchanged revisions, cancellation, missing prerequisites or the configured limit of zero to two retries. The latest five reports are visible above Changes. Report logs are bounded and filtered heuristically. They may still contain project data.

The shared issue update handler requires a completed Crew execution with a matching configuration, clean revision and passing or explicitly skipped report for Review and successful terminal states. Cancellation remains available. Cards without Crew executions keep their existing behavior.

## Consequences

Only enable this for trusted code. Package scripts, build scripts and tests execute with local privileges. Direct folders without Git worktrees cannot satisfy the gate. Changing settings or editing the verified revision requires another Crew turn. Verification does not approve, merge, push or deploy changes. Browser checks and command interception remain separate capabilities.
