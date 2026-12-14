# ADR-075 Reserve external turns during local setup

**Status** Accepted
**Date** 2026-12-14

## Context

A one-time Crew turn could end during setup. A report of zero external actions cannot establish that replay is safe.

## Decision

For new one-time EXTERNAL_LIMIT resume decisions with remediation enabled, Captain checks local setup read-only before dispatch. The existing grant stays bound to the session. A versioned environment_ready report needs changed evidence and passing setup proof. Only then can the existing dispatch transaction spend the grant. Setup proof is Captain-reported and does not establish acceptance or authorize a wider scope.

Temporary setup waits use the existing two scheduled checks. After that, automatic checks stop. New evidence can advance setup immediately. A new permission request withdraws the reservation and goes to Owner. Pausing invalidates pending reports.

For completed turns under ADR-074, new acceptance proof or a concrete change of scope can end a wait early. Chat and timeouts cannot replace a consumed grant. MCP may fill a missing wait version from a recent status read for the same Captain, session and finding. It never infers readiness or success.

## Consequences

Existing decisions keep their original semantics. Local recovery and executor changes remain subject to ADR-073. A runtime failure after dispatch still consumes the turn because the ledger cannot observe every external effect.
