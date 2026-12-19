# ADR-125 Native session continuity for Captain and Crew

Status — Accepted
Date — 2026-12-20

## Context

Creating a child thread on every follow-up split a single conversation across native Recents. Restoring a conversation by directory alone would also mix separate chats in the same workspace.

## Decision

Look up the last retained coding turn by HiveDeck session ID and executor. A new workspace or chat has no such turn and starts fresh. The queue, Captain, PR and handoff paths use the same lookup. A reset that discarded part of a mutable thread invalidates that thread for these six adapters. Explicit implementation starts and isolated Codex reviews keep their existing behavior.

- Codex resumes by thread ID with the current provider, tool configuration and permissions. It excludes past turns from the response.
- OpenCode and MiMo check the session ID and any returned directory before posting to the existing session.
- Gemini, Qwen and Copilot use ACP load when advertised and suppress transcript replay. If load is unsupported or the resource is missing, restore local history in a new native session and record its returned ID.

A missing Codex rollout or OpenCode session can trigger a fresh start before a prompt is submitted. Never replay a submitted prompt on a transport or authorization error. Router and MCP settings remain owned by the existing launch paths.

## Consequences

Unavailable native history can mean a new ID and loss of provider-only context. A client without ACP load can still create multiple IDs. Explicit reviews remain distinct. To audit old IDs, run `python3 scripts/audit-native-sessions.py dev_assets/db.v2.sqlite`. The report reads metadata only. Keep ancestors referenced by paginated history and any branches with uncertain lineage. Matching titles alone cannot establish that archiving a parent is safe.
