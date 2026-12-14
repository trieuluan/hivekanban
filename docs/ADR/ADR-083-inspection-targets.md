# ADR-083 — Independent runtime observations within one decision

**Status** Accepted
**Date** 2026-12-14

## Context

A container check hid discovery and blocked a subsequent PostgreSQL request for ten minutes, including after a finding version change. A running container cannot establish a database connection.

## Decision

Record the typed recipe at claim time. Match observations within one decision and linked session by full container IDs, database and role, or immutable image digest and sorted ports. A proposal can reuse a matching observation for ten minutes from start on the same checkout. A changed discovery snapshot invalidates the match. Discovery remains advisory and bounded. The latest twelve successful checks are visible across finding versions. Older rows without recipes cannot suppress new proposals.

Serialize writes by finding version. Identical pending requests return status. Competing targets wait for the active request. Captain uses can_propose_inspection to request missing checks. The Owner uses can_inspect to approve an immutable plan. ADR-080 still limits automatic execution to one saved check per decision.

## Consequences

History is advisory. Only the current observation can support a runtime-inspection report. Recheck container identities before accepting the report and before handing the grant to Crew. A historical result never renews an approval. Availability of a loopback port is a point-in-time observation and must be checked by the eventual binder.
