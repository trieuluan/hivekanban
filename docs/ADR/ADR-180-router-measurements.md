# ADR 180 — Verified outcomes for the Auto Routing dashboard

Status — Accepted

Date — 2027-01-02

## Context

ADR-167 retired HiveMind and kept operational routing independent of ratings.
Request counts and HTTP success tell us little about whether the work passed its checks.

## Decision

Preserve operational routing and the existing project grants. Capture the first
successful local Auto receipt per execution. Ignore helper calls. Missing receipts,
interrupted successful streams, mixed models, projects, roles or ports invalidate
attribution. The local outbox expires after seven days and uses an opaque event ID
and increasing revisions. Only the matching local router can accept the original
receipt for its key and role. No text, project identifiers, paths, logs or credentials
are included in the body.

Only completed checks, confirmed test failures, exact owner-approved plan
snapshots and validated Captain read-only acceptances supply evidence. A timeout,
a blocked check, advisory discovery, a process exit or a board transition alone
supplies none. Reopening a Captain acceptance invalidates its result while the
receipt and review remain available. Removing a client grant clears its local queue.
No historical outcomes are inferred.

## Consequences

A bounded worker retries independently of inference. HiveRouter must support
the observations endpoint and enable Auto, recording and feedback. Older
versions cannot treat these observations as training signals. The dashboard
shows scoped pass counts. The router continues to ignore these data in ranking,
exploration, cooldowns and fallback. Mixed work can be underrepresented.
