# ADR-107 Live Captain attention and read-only acceptance

Status — Accepted

Date — 2026-12-16

## Context

Historical Captain reports can outlive decisions. A completed process or a research tag cannot establish coverage of a task.

## Decision

Extend ADR-102 and ADR-106. The project plan-runs response supplies the current decision, review or optional suggestion for each visible open card. Pending tool requests from the workspace stream take priority. Suggestions do not increment the action count. The Captain panel subscribes to coalesced SQLite commit notifications and refreshes the shared query on connection and change. Periodic reconciliation covers missed events and external writers. Chat remains a historical record.

Captain declares the exact evidence checklist for a standalone observation task at creation. Crew checkpoints each criterion. Captain inspects the actual results against the original request and can submit `accept_read_only` for the delivered review receipt. The server checks current scope, latest claims, active holds, pending decisions, workspace and Git state. It writes the acceptance record and Done transition atomically. A repeated receipt cannot close a reopened issue.

## Consequences

No historical opt-in, owner approval, merge, push or execution grant is inferred. Legacy reports, plans, ambiguous terminal columns and incomplete evidence require normal review or follow-up. Evidence quality and external effects still require Captain judgment. SQLite can verify recorded claims and Git can inspect local state, but neither can prove what happened on a remote system.
