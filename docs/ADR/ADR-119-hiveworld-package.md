# ADR-119 — Deliver Orbit as a HiveWorld package

**Status** Accepted
**Date** 2026-12-19

## Context

Orbit shares session controls and approval rules with Classic (ADR-117 and ADR-118).
Keeping the renderer in HiveDeck tied changes to the galaxy, city and office to the entire web workspace.

## Decision

Maintain game sources, assets, tests and the offline rehearsal in the separate HiveWorld repository.
Pin a versioned, compiled ESM archive in vendor and verify its integrity through the pnpm lockfile.
Load the package and stylesheet on demand at `/operations/orbit`.
Resolve `@hiveworld/host-v1` to the HiveDeck adapter. Share React, routing and query state with the host.
Keep data access, session operations and permission checks in HiveDeck.

## Consequences

Clean installs work without a sibling checkout. The archive contains executable code and must be reviewed like a dependency.
For a release, run HiveWorld tests, build, check:host against HiveDeck, then pack a new version.
Update the dependency and lockfile together. Verify a frozen install, Classic smoke and Orbit office smoke on a test backend.
Revert the dependency and lockfile together to roll back subsequent releases.
This change requires no database migration. The standalone rehearsal uses simulated data.
