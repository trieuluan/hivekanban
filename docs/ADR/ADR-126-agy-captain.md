# ADR-126 AGY Captain in Auto mode

Status — Accepted

Date — 2026-12-20

## Context

ADR-031 predates the AGY CLI integration. The CLI can run in print mode and resume a conversation by ID. In headless Auto, AGY still asks before calling MCP tools and cannot display that prompt.

## Decision

Use the existing Captain loop, initial instructions and workspace-scoped HiveKanban endpoint. Pass the linked repository directories alongside skill directories. Keep the sandbox and run AGY with its own server process. In Auto, grant each MCP server injected for this Captain or Crew run a process-local [AGY permission rule](https://antigravity.google/docs/permissions/?tab=cli) through `--settings`. Reserve the Captain server name for HiveKanban. Rebuild exact server rules on every launch and resume after role, project and activation filtering. Never derive grants from existing workspace or global settings. Plan receives no automatic grants.

Reject Captain Plan and Supervised at dispatch. Plan omits the required MCP endpoint and Supervised needs an interactive approval channel. A Captain can still dispatch Crew Plan tasks. The existing project checks remain authoritative for all MCP calls.

## Consequences

AGY Captain requires an installed, authenticated CLI. Follow-ups reuse the AGY conversation. Switching executor requires a fresh session. Test dispatch against an isolated project with three independent cards and check overlap in the execution records. Confirm that a cross-project request fails and that board changes wake the same conversation.
