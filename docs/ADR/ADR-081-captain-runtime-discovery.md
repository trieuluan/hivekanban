# ADR-081 — Discover local runtime evidence for reserved preflight

**Status** Accepted
**Date** 2026-12-14

## Context

ADR-074 locates registered Git worktrees. ADR-080 requires pinned targets for local inspection. A Captain without a shell can exhaust both notices before it knows which container serves the checkout. Compose deployments can share a project name and image while using different databases.

## Decision

Use a server-side discovery pass before collecting pending grants. Captain can request the same pass through `runtime_preflight` with `discover=true` and the exact session, code and version. This operation cannot carry a proposal. Reading status only returns cached observations.

### Target identity

- Require an idle, active external reservation linked to one card. Skip paused, archived, terminal, scheduled and busy work, current proposals and usable automatic inspection rules.
- Compare registered Git identities and compute the checkout digest. Report installed developer tools without launching them. Keep ambiguous checkouts unresolved.
- For Docker or local loopback requests, filter running containers by exact Compose labels. Consider registered locations or a direct deployment directory under the local ops directory. For the latter, require a release manifest with a known Git commit and a matching image. Treat names, paths and manifest contents as untrusted hints.
- Select one service using the approved scope and task title. Return a suggested immutable image and explicit loopback ports, or container metadata. Record a PostgreSQL candidate only in the same deployment with a unique shared network. Captain must still verify the actual connection through an approved channel.
- Never source environment files, read container environments, submit SQL, bind ports or change services during discovery. Approving an inspection follows ADR-080. Recheck the captured checkout and runtime identity around a matching probe. Discard changed observations.

### Evidence and notifications

Use an expiring database lease to serialise scans. Run one scan per pass with a 20-second limit, a 90-second refresh interval per decision and a 180-second freshness limit. Recheck eligibility before publishing. A late worker cannot overwrite a replacement lease.

Share bounded evidence with directly related cards in the same project. Match recent inspections by checkout digest and image. Mark previous offline revisions as historical. A terminal card may have been cancelled. Never carry over approval, readiness or execution rights.

A new observation can reopen notification for a parked grant. Deduplicate fingerprints across restarts and limit each decision to three automatic wake-ups. Keep the original grant, version, setup checks and execution budget. The Captain must verify the missing preconditions before Crew dispatch.

## Consequences

Deployment layouts without a verifiable project link and multiple plausible services stay unresolved. A missing Docker daemon or an unknown database role does not justify guessing an identity. Changes to a pinned target require fresh validation. Discovery does not automate Demo, trading, HALT, deployment or access to another account.
