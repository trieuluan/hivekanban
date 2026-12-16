# ADR-102 — Captain review outcomes

**Status** Accepted

**Date** 2026-12-16

## Context

ADR-097 counted review deliveries. Two successful Captain executions could leave an issue marked stalled while the Owner was reading the report. A column change could also discard an outstanding receipt. Process status and delivery count cannot establish a review decision.

## Decision

Retain ADR-097 scheduling, holds and bounded recovery. The scheduler passes a fresh receipt for each delivery. Captain calls `resolve_review` once for each item in the batch. The local backend checks the receipt, issue, project Captain workspace and running execution in one conditional write. It accepts the same decision again while current. A replacement receipt clears the previous decision and rejects late writes.

| Decision | Effect |
| --- | --- |
| resolved | Acknowledge the event |
| awaiting_owner | Show the request for a decision |
| blocked | Show the reported obstacle |
| delegated | Require a running linked Crew process |
| waiting | Require a pending linked Crew wakeup |

Decisions record a summary and stop reminders for that event. Delegation and scheduling still use their existing tools. New evidence can open a fresh review. A terminal column retires review records. Moving a card clears a prior Owner request or blocker while preserving outstanding deliveries.

If no decision arrives, allow one retry after the existing two-minute interval. Exhaustion shows an unconfirmed decision, or an execution failure if the final process failed. A killed turn stays stopped. The board receives the most urgent visible state per issue. Neither a decision nor migration changes task status or execution rights.

## Consequences

Legacy completed Crew deliveries with a completed Captain turn in recognized review columns are presented as waiting for the Owner. No historical chat is parsed. Unknown cases stay unconfirmed if out of retries. The project-scoped MCP transport remains part of the trusted local application. The receipt guards against stale writes and does not authenticate remote users.

Verify upgrades using the ignored server test `review_upgrade_preserves_board_without_redispatch` with HD_BOARD_READONLY, HD_REVIEW_CARD and HD_OTHER_CARD. The test migrates a copy, reconnects and checks both cards without starting an executor.
