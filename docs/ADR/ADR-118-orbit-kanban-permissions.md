# ADR-118 Shared execution permissions

Status — Accepted on the Orbit worktree
Date — 2026-12-18

## Context

The two interfaces share sessions. A follow-up may contain only an executor ID.
Previously the model picker, the execution record and the native process could
disagree about approvals. An MCP server grant also covered unrelated tools.

## Decision

Resolve the launch configuration before storing a coding action. A bare turn
inherits the same executor's last profile and policy. An active planning
boundary takes precedence. A missing profile or unsupported AGY supervision
stops the launch. Show the recorded mode alongside current profile limits and
owner holds in the shared selector.

Captain MCP requires a running orchestrator. Validate project, issue and
execution references for the automatic tools. Restrict Plan to named reads.
Keep owner approvals outside the Captain router. Use bounded stage creation
and handoff for autonomous work. Both interfaces consume the resulting
workspace transfers. Generic shell escalation, arbitrary session prompts and
browser interactions stay outside the automatic MCP list.

Managed offline stages use the configured phase executor when the adapter
can enforce the stage limits. AGY supports design in Plan. Headless Claude
supports read-only design and QA. Codex implementation requires an isolated
workspace-write profile. End the flow for owner review after QA.

## Consequences

The owner must explicitly opt in to server commits with
`HIVEKANBAN_AUTO_COMMIT=1` and the commit reminder setting. Captain,
managed stages and Plan remain excluded. Child Git identity and command
guards reduce accidental commits. They do not isolate arbitrary processes.
The local HTTP server remains a single-user trust boundary.
