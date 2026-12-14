# ADR-091 Task delegation for Captain and Crew

**Status** Accepted. ADR-092 supersedes the message matching and submission rules.

**Date** 2026-12-15

## Context

A Captain could discover a capability while the Crew still needed a separate resource decision. Old issue descriptions, previous observations and agent messages may contain imperative text. None establish Owner intent.

## Decision

Record a bounded goal when the Owner submits a recognized single-line message in the existing project Captain composer. Treat this submission as the assignment, including when the subsequent chat delivery queues or fails. The Owner endpoint is separate from MCP follow-ups, automatic turns, retries and steering. The local API assumes the trusted single-user boundary described in ADR-087. An unsandboxed process with direct access to the API or database is inside this trust boundary.

The following examples use a card ID in the current project.

| Owner message | Scope |
| --- | --- |
| BOTT-132 kiểm tra schema local | Inspect public PostgreSQL structure and Alembic revision on the verified local pair. No business rows. |
| BOTT-132 lên VPS test trực tiếp | Run the registered staging test once. |
| BOTT-132 kiểm thử Demo cô lập | Run the registered isolated Demo test once. No broker operations. |
| BOTT-132 thu hồi ủy quyền | End the active goal. |

English equivalents are `check local schema`, `test on staging VPS`, `test isolated demo` and `revoke delegation` after the card ID. Additional instructions and ambiguous requests stay ordinary chat. No backfill from historic text. Keep normal local worktree permissions and explicit decisions for scope expansion, shared writes, deployment and external effects.

A goal belongs to one project and issue. A second Captain session and a uniquely linked Crew workspace can use the same record. The task has one active goal. Repeating it preserves the original ID and attempt. A pause, terminal status, hidden status, project move or revocation ends the delegation. Reopening the card cannot restore it. Revocation prevents new claims and discards late results. It cannot undo an already submitted remote operation.

Use the existing context_status and runtime_preflight tools. An open remediation keeps its current gates. A verified schema goal can fulfill a pending catalog request without a second click. Preserve the original version, decision and runtime checks at claim time. Bind the first verified container pair and checkout digest. A change needs reassessment. A receipt for a different runtime revision is diagnostic only. Existing ADR-090 resource grants and exceptions keep their original limits.

Outside remediation, the server accepts a single atomic standalone attempt per assignment. An uncertain outcome stays spent. Read the recorded result before explicitly revoking and reassigning. An observed schema alone never proves acceptance.

## Operator setup

Provision non-production test accounts once per project. In the HiveKanban asset directory create `task-test-targets.json` with project UUID keys. Omit unused targets.

```json
{
  "00000000-0000-0000-0000-000000000000": {
    "staging_test": "qa@staging.example.org",
    "demo_test": "qa@demo.example.org"
  }
}
```

The administrator must verify the environment and restrict the account to the corresponding fixed test program. The target must have a trusted SSH host key and noninteractive authentication. Configure a forced command that handles `hivekanban-test staging_test` or `hivekanban-test demo_test`, enforces isolation and a server-side timeout, and returns zero only on success. No password, agent command, card text, branch or secret is sent as a command argument. The local timeout is 60 seconds. Only the outcome returns. Never register production, live trading or destructive test programs.

## Consequences

The backend can authorize a test profile and reuse the result across sessions without adding a tool per command. Operators remain responsible for the installed test program and the SSH account. A test outcome alone cannot attest to the deployed revision. The executor's existing isolation and plan gates remain necessary.
