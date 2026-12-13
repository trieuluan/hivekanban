# ADR-073 Bounded Crew recovery

**Status** Accepted
**Date** 2026-12-14

## Context

A completed process can return the same failing reproduction on every turn.
Starting a conversation with a different executor used to strand an approved
session-specific grant. Restoring spent grants on failure would also replay
operations with ambiguous outcomes.

## Decision

The card and finding retain the original issue title and description, the
Owner's current boundary and the retry ledger. The goal is context only.
An explicit offline approval in the shared decision form snapshots a budget
of one to three turns and the eligible fallback list. Older decisions, chat
shortcuts and external operations never inherit these permissions.

Captain reviews every completed turn and failed CLI in this mode. The service
records executor, strategy, outcome, test evidence and Git digests. It checks
HEAD, tracked changes and untracked names. No raw patches enter the ledger.
Captain remains responsible for interpreting tests and checking acceptance
criteria. A first stall starts fresh with a request to change approach.
Further stalls prefer an installed, permitted alternative. A confirmed quota
error can switch immediately. With no suitable alternative an independent
reassessment can use the current executor in a fresh conversation. Each attempt
costs one remaining turn, including failures. No automatic retry follows a stop.

A handoff stages a new session, checkpoint and grant binding in the review
transaction. The old session cannot spend that grant. Only a broken checkout
with explicit clean-workspace permission can stage a separate single-repository
workspace. Its source branch is the starting point. The source checkout keeps
its uncommitted work. Direct folders, repositories with file-copy rules and
unverifiable checkouts are excluded.

For a temporary dependency after a resume grant, schedule a Captain review
after 15 minutes and once more after an hour. The active Captain may inspect
permitted evidence, never replay a mutation. A persistent blocker parks
the card. A request for new scope requires new evidence and a decision brief.

## Consequences

This extends ADR-071's original-session rule only for new explicit recovery
approvals. Existing verification and completion gates remain. Settings default
to no fallback and no clean workspace. A configured CLI may still need login.
The ledger controls launches, budgets and transitions. It does not sandbox
shell commands or independently prove an agent's report. No router is needed.
