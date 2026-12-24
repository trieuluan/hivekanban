# ADR-149 — Review published plan versions

**Status** Accepted

**Date** 2026-12-25

## Context

A transcript can contain checkpoints, partial presentations and multiple revisions. An executor may be idle at a permission prompt while its process still runs. Neither transcript order nor a running flag identifies what the Owner is approving.

## Decision

The host stores each published snapshot and its exact Markdown, standalone HTML and preview notes in SQLite, keyed by issue and version. The current CLI files remain in the workspace artifact directory. Inline media travels with the HTML. A publication transaction also moves the workflow pointer. The host restores the previous files on ordinary write failures. A crash between file replacement and database commit can leave a mismatch. Verify the hashes again before approving and require a new plan if verification fails.

Captain feedback and decision receipts belong to the reviewed version. Replay within a turn does not advance the version. A requested revision starts a new round even for identical text. Unverified transcript history stays read-only. Pre-migration files do not establish historical versions.

Board and Workbench share a review component. Only explicit navigation opens Workbench. The selected version pins the preview and actions. Draft selections and feedback live in memory for that issue and snapshot. Changing the current publication locks decisions until the Owner opens it.

Managed Codex finishes its planning turn after host publication. A native permission request can remain parked for other adapters. Only a matching Plan permission can be stopped. A short SQLite claim serializes stop with publication. The existing workflow compare-and-swap protects the decision. Confirmed queue IDs are reserved until dispatch succeeds.

## Consequences

History survives transcript removal. Deleting the issue deletes its history. Database size grows with published documents. External resources are outside the offline mockup contract. A failed dispatch with evidence of a newer process requires reconciliation before retry.
