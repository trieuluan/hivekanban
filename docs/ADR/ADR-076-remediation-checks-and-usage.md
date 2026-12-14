# ADR-076 Bound repeated setup checks and account for automatic turns

**Status** Accepted
**Date** 2026-12-14

## Context

A Captain could release an external reservation using a source review alone. Crew could then stop on local setup, leaving the Captain waiting for an outside event that would never occur. Automatic turns and native CLI usage were hard to attribute to a card.

## Decision

Keep the single-use reservation from ADR-075. Require distinct redacted observations of runtime, target, isolation and cleanup with passing setup proof. Check that the registered repository and worktree share a Git common directory. Expose both revisions as hints. Bind the receipt to the session and linked Git checkout. Check it again at dispatch and expire it after ten minutes. Direct folders have no Git fingerprint. The executing agent must still verify the target and isolation before any effect.

Captain can report incomplete local investigation before dispatch or during review. Record normalized approaches per decision and return the methods tried and remaining checks. A different error label alone cannot reset the limit. Stop automatic investigation on a duplicate or the third attempt. Keep completed grants spent. A confirmed external dependency can use the existing bounded wait schedule with explicit not_run evidence and EXTERNAL_DEPENDENCY. MCP can complete a missing version and milestone from a recent matching status read and a structured not_run report. It cannot infer readiness, acceptance or permission. Acceptance requires a fresh passing result. Preserve the executor and workspace restrictions from ADR-073.

Backend ticks follow board changes, due reviews and grants. A launch alone does not trigger another tick. Include affected issue IDs for small batches. Omit repeated routing details for identical MCP status reads within one minute while retaining current evidence, environment and decisions.

Prefer native final usage over proxy fragments for the same execution. Attribute automatic Captain turns to a card only for a single target. Charge multi-card turns to the Captain workspace. Optional rolling limits apply between turns to reported new input, cache writes and output. Zero disables a limit. Show the proportion of measured executions when provider data is incomplete. Missing provider data can understate usage. Owner chat remains available.

## Consequences

Reported observations cannot independently prove runtime isolation or absence of prior external effects. No migration refunds a spent grant. A stopped investigation requires new evidence or a genuine scope change. The usage counters support diagnosis and soft limits. They cannot enforce a provider billing ceiling or reconstruct missing historical measurements.
