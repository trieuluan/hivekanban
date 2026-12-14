# ADR-089 Automatic Docker metadata for verified project containers

**Status** Accepted

**Date** 2026-12-15

## Context

An approved preflight could inspect the suggested worker automatically. Asking for the database container immediately afterwards created an Owner request because the receipt advanced the finding version and the original suggestion only named the worker. An image and port suggestion also hid eligibility for a simple container read.

## Decision

For a current reservation, resolve container IDs from the server's project observations independently of the suggested operation. Include the worker, verified services in the same deployment and the unique PostgreSQL candidate from ADR-088. A local metadata read needs no additional approval. Keep port binding, SQL and targets outside that set under ADR-080.

Refresh discovery for the current version before proposing a container read. An active discovery lease delays the proposal. Reuse matching receipts. Otherwise claim a verified read directly under the existing version and session checks. Compare live container identity and checkout on both sides of the observation. A failed or interrupted check cannot trigger automatic replay.

A background tick can recover a previously pending container plan from the same decision and session. An older snapshot only pins the expected targets. The worker still verifies current identity. A pause, competing claim, changed version or previous attempt prevents automatic recovery.

## Consequences

No schema migration or client change is required. Metadata does not establish a database connection, schema compatibility or acceptance. Existing permissions and Crew budgets stay in effect.
