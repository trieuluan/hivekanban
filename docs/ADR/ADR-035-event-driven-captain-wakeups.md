# ADR-035: Event-driven captain wakeups

- **Status:** Accepted
- **Date:** 2026-11-17

## Context

The backend captain loop (ADR-031) sent the captain a tick every 5 minutes. Each tick is a full model turn over the captain's session, and most of them found nothing to do. Skipping ticks while the board was idle (an earlier fix) helped, but while any card sat in Todo or In Progress the captain still woke every 5 minutes, even when nothing had moved.

## Decision

`crates/server/src/captain_loop.rs` wakes the captain on change instead of on a timer. Every 15 seconds the backend compares a project snapshot with its previous baseline. It waits at least 20 seconds after a Captain turn finishes. The baseline is captured before startup or resume dispatch so concurrent edits remain visible.

### Filter Captain writes before dispatch (2026-12-23)

SQLite keeps one revision per card. Substantive changes and comments replace the revision and clear the previous attribution. Cosmetic ordering and timestamp updates alone leave it intact. MCP writes from a running Captain record the execution and the revision preceding its uninterrupted sequence of writes in the same transaction.

The watcher suppresses an already handled edit only when the latest successful execution owns the entire sequence back to the baseline. An intervening Owner or Crew edit breaks that match. New queued work, changed approvals, completed or interrupted runs and due review receipts are checked independently. A dedicated plan review leaves other board changes pending. A sleeping Crew run remains active until its wakeup ends.

## Consequences

- An unchanged board has no periodic model heartbeat. Due reviews and Owner grants can still wake Captain. Owner chat follows the direct message path.
- For up to eight targets the prompt identifies affected cards and event reasons. Dispatch and skipped self-writes are logged without card content.
- Crew events use a shared path for all executors. Headed Captains manage their own loops.
- The baseline is in memory. After a backend restart the watcher reads a fresh snapshot. Durable reviews and grants retain their own delivery state.

### Owner grants (2026-12-14)

A remediation decision can leave every board timestamp unchanged. The backend loop now checks the persisted grants on each poll and on ledger notifications. An idle Captain can handle a new grant immediately. Busy sessions, queued prompts, cancellation and terminal cards retain their existing protections. A project loop takes priority over the global loop.

The tick carries only Crew session identifiers, finding codes and versions. Captain must recheck context and use the normal bounded launch path. A successfully submitted tick marks a notice and leaves the grant intact. A pending grant gets at most one reminder after two minutes. Only a Crew reservation consumes a grant. If startup fails before a process exists, the matching reservation is refunded. Headed Captains continue to manage their own loop.

Activity listens for card-scoped invalidations, rereads the ledger on reconnect and polls as a fallback. The UI distinguishes a grant awaiting delivery from a submitted notice and a running Crew process.
