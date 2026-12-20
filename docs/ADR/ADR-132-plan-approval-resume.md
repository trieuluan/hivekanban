# ADR-132 — Native conversation continuity on plan approval

**Status** Accepted

**Date** 2026-12-20

## Context

Plan-First uses a read-only process and temporary MCP gateways (ADR-130 and ADR-131). The implementation needs the reviewed context and the current implementation profile.

## Decision

Start a new process for approval. Bind native resume to the reviewed execution in the same HiveDeck session. Require a completed PLAN turn, the same executor, no later retained coding turn, and a native ID with no discarded or foreign history. Supply the complete reviewed handoff in both paths.

- Antigravity requires an explicit implementation model and an existing conversation with matching cascade ID and recorded steps.
- Claude Code headless requires a matching transcript under the effective project directory. Select the current permission mode on launch.
- Codex uses app-server. Before sending input, compare thread identity, model, directory, sandbox mode, approval policy and MCP connections. If verification fails, start a fresh thread and check its execution settings.

Use a fresh conversation for missing or incompatible history and for other executors. Keep existing Plan-First eligibility checks. Never retry automatically after submitting the implementation prompt.

## Consequences

AGY and Claude CLI checks establish local history availability before launch. Their launch flags and actual tool behavior require integration tests when CLI versions change. Historical messages can refer to obsolete tools. The handoff tells the agent to use the current tool set and respect current permissions.
