# ADR-098 Disposable local test targets

**Status** Accepted
**Date** 2026-12-16

## Context

A local test could finish and remove its database while a subsequent Captain turn still requested a remote Demo registration. Closing the child also removed the evidence from dependency reviews.

## Decision

For local rehearsals, use the same bounded one-shot execution for `demo_test` and `isolated_test`. Require an explicit Owner assignment covering packaging, an isolated fresh PostgreSQL migration, verification and cleanup. Reject generic Demo requests. Retire legacy Demo SSH grants. A remote staging VPS remains a distinct trust boundary.

Use the latest child attempt, matching the project, direct parent, approved plan, repository, Crew link and verification revision. Preserve evidence after Done. Exclude hidden and cancelled children and incomplete cleanup. Recheck a receipt in the Owner transaction before returning it. A receipt identifies past work and confers no authority.

## Consequences

You can review a local result after the container disappears. No manual local endpoint registration is needed. A verified schema cannot satisfy external acceptance. The local runner has no access to a broker. Broker testing requires separate authority, independently established ownership of a dedicated Demo position and a feasible cleanup path.
