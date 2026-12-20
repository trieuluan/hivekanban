# ADR-133 — Native CLI planning and agent permissions

**Status** Accepted
**Date** 2026-12-20

## Context

HiveDeck duplicated CLI permission checks and substituted a separate MCP gateway during planning. An extra sandbox also prevented Git from updating the linked worktree metadata during implementation.

## Decision

Use the CLI's native planning mode and the configured agent profile. Keep the usual plugin selection, role boundaries, managed stages and command guards. Remove the Plan-First MCP gateway and extra filesystem sandbox. An unsupported planner returns an error before launch.

HiveDeck collects the proposed plan and mockup for review. Approval starts implementation with the same executor's DEFAULT profile unless you choose another agent or policy. Reuse a verified conversation where supported. Otherwise pass the approved plan to a fresh process.

## Consequences

Plan-First controls when HiveDeck starts implementation. A CLI or MCP can still write before approval. Enable only trusted tools and choose your profile permissions accordingly. For example, AGY with permission checks skipped can edit files during planning. An explicitly enabled sandbox may still restrict Git commits.
