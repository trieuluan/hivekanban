# ADR-097 Durable Captain reviews and project watchers

**Status** Accepted
**Date** 2026-12-16

## Context

A worker can exit without completing its task. A workspace can exist before the first process starts. The previous review counter could expire as soon as a Captain turn launched, leaving no visible reason for an idle card.

## Decision

Persist the execution ID for each delivered review. Use the same SQLite view for dispatch and board status. Wait for active work, scheduled wakes, holds and inspections. Revalidate the receipt and project under the claim lock. A new event supersedes the previous execution. Retain the assignment reminder until the first coding process starts.

Allow one reassessment after two minutes if evidence is still actionable. A killed turn stays stopped. Pending plan approval and verified local evidence under a schema-only hold have distinct visible states. Surface exhausted reviews on the board. A reminder grants no execution rights and never replays a test. A completed local run leaves no reusable database.

Persist explicitly started backend project watchers. Restore only a supported headless executor on the same active project workspace with a matching scope. Stop and archive retire intent. A generation protects a replacement from an older watcher exiting. Legacy sessions, global loops and headed processes do not opt in through historical records.

## Consequences

The first upgrade may require starting the project watcher once. The system records observable progress and bounded retries. The Captain remains responsible for deciding how to continue within permissions. No automatic transition to Done follows from a successful process, plan approval or local verification.
