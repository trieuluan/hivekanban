# ADR-050: Scheduled Session Wake-ups & Split Stall Watchdogs

**Status**: Accepted  
**Date**: 2026-12-08  
**Relates to**: ADR-030 (in-repo captain), ADR-031 (backend-driven loop), ADR-035 (event-driven captain wakeups), ADR-048 (cross-agent shared memory)

## Context

When a coding agent (Captain or Crew) intentionally waits for a future wall-clock target or long external event (such as measuring trading candle metrics 15–20 minutes after deployment via `until [ "$(ssh ... date +%s)" ... ]`), running a shell loop inside the CLI collides with three independent ceilings:

1. **Claude post-turn background watchdog (`crates/executors/src/executors/claude/protocol.rs`)**: Any `run_in_background: true` tool call still active after `CLIMessage::Result` was treated identically to a stalled subagent (`POST_TURN_BG_STALL_TIMEOUT = 120s`, `POST_TURN_BG_MAX_TIMEOUT = 300s`), killing background `Bash` waits at 2:00.
2. **Universal mid-turn stall watchdog (`crates/local-deployment/src/container.rs`)**: Any synchronous wait without conversation log progress is terminated after 10 minutes (`HIVEKANBAN_AGENT_STALL_TIMEOUT_SECS = 600s`).
3. **CLI internal background limit**: Claude Code CLI itself terminates headless `Bash` and post-turn background tasks at 10 minutes (`"Background tasks still running 10m after the last turn; stopping the session."`).

Raising shell timeouts alone cannot exceed the CLI's 10-minute ceiling and would blind the hang guard against genuinely stuck commands (such as unbounded `find /`).

## Decision

Adopt a two-layer synchronization architecture:

### Layer 1 — Backend-driven `schedule_wakeup` for waits > 2m / clock targets
- **SQLite persistence (`crates/db/migrations/20261208000002_add_session_wakeups.sql`, `crates/db/src/models/session_wakeup.rs`)**: Stores `pending` wake-ups per `(workspace_id, session_id)` with `wake_at`, `delay_seconds` (bounded `10s..86400s`), `reason`, and `chained_hop` (guarded by `MAX_CHAINED_WAKEUPS = 12` consecutive auto-wakeup turns without owner interaction; any owner turn resets the chain counter to `0`).
- **Scheduler (`crates/server/src/wakeup_scheduler.rs`)**: Recovers interrupted `firing` rows on startup, claims due rows atomically, waits if the session is currently `Running` (or within a 5s post-completion debounce), and resumes the exact session via `run_follow_up` with the `<!-- hivekanban:scheduled-wakeup -->` marker.
- **Zero-config scoped MCP (`crates/mcp/src/task_server/tools/wakeups.rs`, `crates/server/src/routes/mcp_http.rs`)**:
  - Captain connects to `/mcp/captain/{workspace_id}` with `schedule_wakeup`, `list_wakeups`, and `cancel_wakeup` exposed directly inside `hivekanban`.
  - Crew workspaces automatically receive `hivekanban-wakeup` at `/mcp/wakeup/{workspace_id}` across all CLIs.
  - `get_execution` surfaces `pending_wakeup`, and `captain_loop::watch_state` treats a completed Crew run with an active `pending` wake-up as still in flight (`running`) so Captain is not woken prematurely.
- **UI & Composer (`ScheduledWakeupBanner`, `DisplayConversationEntry`, `WorkspaceSummary`)**: Because the CLI exits cleanly after calling `schedule_wakeup`, the session stays `Idle` (0 CLI processes, owner can still chat at any time without losing the scheduled wake-up), shows a live countdown banner above the composer with **Wake now** and **Cancel**, renders wake-up turns as compact timeline dividers, and displays `⏱ HH:MM` sleeping badges on Kanban cards and the Captain panel.

### Layer 2 — Split Stall Watchdogs for short in-turn waits (2–10m)
- **`crates/executors/src/executors/claude/protocol.rs`**: Distinguishes `BgTaskKind::Subagent` (keeps strict `120s` stall / `300s` max) from `BgTaskKind::Bash` (`run_in_background: true`), preserving `BgTaskKind::Bash` across `task_started`, respecting `input.timeout` clamped to `[120s, 600s]` (default `600s` via `HIVEKANBAN_BG_BASH_TIMEOUT_SECS`), and emitting `hivekanban_bg_wait` so the chat status row shows `"Waiting for N background task(s)"`.
- **`crates/local-deployment/src/container.rs`**: Extends `inspect_progress_snapshot` to read explicit tool `timeout` metadata on active `ToolUse` entries (`Created`) and raise `effective_timeout` up to `HIVEKANBAN_AGENT_MAX_STALL_TIMEOUT_SECS` (`900s`).

## Consequences

- Long/wall-clock waits (> 2m) survive beyond 10 minutes and across backend restarts with zero idle CLI processes and unobstructed owner chat.
- Short background `Bash` waits (2–10m) are no longer killed at 2:00, while stalled `Task` subagents and unbounded root scans remain guarded at 2m / 10m.

### 2026-12-13 — Temporary servers after a completed turn

The Claude protocol and the generic runner share command recognition and a 30-second grace period. A session can close early only when every remaining task is a recognized server or watcher. A concurrent build, test or subagent retains its own deadline. Claude publishes a fixed label for a single recognized server so command arguments and environment values stay out of the status line.

For other CLIs, the runner requires an explicit idle message and a matching number of active command entries. Incomplete evidence keeps the configured idle grace (120 seconds by default), extended for explicit finite tool timeouts. Pending approval suspends idle cleanup. Cleanup stays scoped to the CLI session. Crew prompts also ask agents to stop their own temporary servers and preserve managed previews.
