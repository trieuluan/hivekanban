# ADR-088 Project runtime discovery

**Status** Accepted
**Date** 2026-12-15

## Context

ADR-081 used words from the approved decision to decide whether to enumerate Compose metadata and identify a database. A localized request to inspect a runner and its local DB could miss both. A split workspace may also use a different revision from the deployed service.

## Decision

For each eligible preflight, discover local metadata by project and registered repository, regardless of how the decision is worded. Share the bounded Compose inventory for up to 15 seconds per project, repository and Compose name. Resolve trusted roots and release manifests separately for each workspace. Service names and ports in the request are hints only.

Report the running revision alongside the checkout revision when known. A unique PostgreSQL candidate must share the deployment and exactly one network with the worker. Discovery cannot establish an actual connection or authorize SQL. Recheck live identity for probes. Never share grants, inspection receipts or execution readiness via this cache.

Refresh changed versions without waiting for the previous version's timer. Respect active leases. New evidence can return blocked work to preflight within the existing notification budget. Keep explicit pauses, running probes, pending approvals and failures out of automatic replay.

## Consequences

An eligible reservation can read local Docker metadata even when its decision omits tool names. Ambiguous targets stay unresolved. A different deployed revision can inform diagnosis but cannot establish acceptance of the checkout. ADR-080 and ADR-083 continue to govern effects and evidence.
