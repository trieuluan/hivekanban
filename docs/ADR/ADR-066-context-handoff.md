# ADR-066 Session compaction and executor handoff

**Status** Accepted
**Date** 2026-12-13

## Context

A resume ID belongs to one CLI. The composer, Captain MCP and automatic maintenance need a common session boundary that preserves queued prompts, worktrees and existing verification.

## Decision

Resolve targets from the executor registry. An optional comma-separated HIVEKANBAN_HANDOFF_EXECUTORS environment variable limits destinations. Orchestrator workspaces also apply the Captain capability matrix. No MCP operation changes model settings, budget, policy or approvals. MCP restore requests require an owner action in checkpoint history.

Use a native follow-up for resumable headless Claude Code and unfocused Codex compact. Record its execution ID before spawning so completion skips commit, verification, repair and card completion. For focused Codex and other executors, stage a fresh CLI conversation for the next user prompt. Handoff and restore create another HiveKanban session in the original workspace. A staged summary is injected at launch without copying the previous CLI resume ID or modifying the user message.

Summaries use bounded prompt and response excerpts, Git paths and QA filenames. When router routing and its FAST role are configured, portable summaries can use the local router. Otherwise use local extraction. Redaction is heuristic. Review the editable summary before switching. No raw HAR, image data, browser cookies or environment dumps are intentionally collected.

## Consequences

SQLite holds local summaries. A checkpoint restores context only. Files, permissions, pending approvals and Git history are not rolled back. The source draft and queued turns stay in their original session. The gauge shows no percentage if usage is unavailable. Automatic threshold checks require measured usage. A busy execution defers manual compaction until completion and queue drain. Long-running terminal sessions can therefore take longer to reach a safe boundary.
