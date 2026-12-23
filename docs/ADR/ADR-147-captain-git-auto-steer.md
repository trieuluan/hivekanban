# ADR-147 — Captain delivery of Git confirmation results

Status: Accepted
Date: 2026-12-24

## Context

ADR-055 sends Git results through the same queue as the owner's messages.
Manual steering (ADR-053) can interrupt and resume a turn or paste into an
interactive terminal. A Git result can arrive while Captain is doing unrelated
work or after the owner has stopped the loop.

## Decision

Persist a pending notice on the confirmation row in the same update as the
outcome. A new receipt identifies each result so an older acknowledgement
cannot erase a later result. The original workspace and session own the notice.
Existing confirmations start with no notice.

Give the owner queue priority. For Claude Code and Codex, deliver a single
result in place only when the latest meaningful activity is the matching
successful Git request and there is no pending approval. Otherwise the active
backend loop combines outstanding results with its next eligible turn.
Keep dedicated plan reviews separate. Denials, failures and partial pushes
come first. Manual steering retains its existing behavior.

Headed Captains collect results during a scoped board read. Never type or
send Enter into the terminal automatically. A stopped loop stays stopped.

## Consequences

Delivery can wait for the current task to finish or the next board read.
A crash between delivery and acknowledgement can repeat a notification.
Receiving a notice grants no new approval and must never repeat the Git action.
