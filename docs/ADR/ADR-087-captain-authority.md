# ADR-087 Captain execution authority

**Status** Accepted
**Date** 2026-12-15

## Context

A split acceptance task can inherit an explicit hold before it has a Crew run. The previous proposal API required a waiting decision. A pause suppressed that decision and left no way to present a revised scope in chat. Repeated static reviews also consumed Owner attention without establishing runtime facts.

## Decision

Use one authority classification for the next action in the remediation ledger. Keep operational readiness, plan gates, proof requirements and remaining budget independent.

* Automatic work includes in-scope worktree fixes, tests, local reads and consumption of a specific approved action once ready. A reservation in preflight authorizes checks within scope only.
* Owner decisions cover scope changes, writes to shared databases, deployment, external connections and Demo effects. Group related effects in the same decision. Bind an approval to the finding version, Crew session and selected scope.
* Forbidden actions include live trading, destructive loss of data and policy overrides. Reject these declared effects at report and option validation. An active pause also forbids execution.

An explicit request to continue a paused task lets Captain present a revised brief through the existing proposal API. The API can only publish choices. An exact proposal revision in the ledger opens the inbox while the execution hold remains in force. A new pause, stale version, archived workspace or completed card invalidates the prior request. Older split cards need an unambiguous linked Crew session.

For ADR-080, allow an exact metadata recheck of a recently discovered local container within an active reservation. Bind discovery to checkout and runtime before and after inspection. Port binds, PostgreSQL and other targets retain their separate target checks and approvals or matching stored rules. Failed or interrupted probes never authorize replay.

Retire new offline renewals from ADR-084. Captain reviews available tracked sources directly. Existing grants keep their original limits and source identity checks. Static evidence cannot prove runtime acceptance.

## Consequences

No historical pause becomes an execution grant. No data migration is needed. Legacy clients may omit effect declarations. Existing card and executor controls still apply. The model interprets direct chat intent and describes effects. The ledger cannot attest to arbitrary shell commands or enforce network isolation outside the executor.
