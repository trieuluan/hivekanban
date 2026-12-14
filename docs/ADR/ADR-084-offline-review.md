# ADR 084 — Separate evidence waits from offline review

**Status** Accepted
**Date** 2026-12-14

## Context

A stopped investigation can describe missing worker counts and database aggregates in next_step. Reusing that text for a Crew turn which excludes runtime access spends a turn without a source for either observation.

## Decision

Treat next_step and wake_when as conditions for continuing. Older clients can park a wait without providing additional fields. Require a separate offline_review question and tracked file for the optional static review after a spent external turn. A server check resolves the regular file in a single linked Crew checkout to a Git blob. Recheck it at approval and launch. Record the approved question and source in the existing ledger. Suppress another renewal for the same blob and finding even when the question is rephrased.

Preserve the existing approval, version, session, idle and pause checks. Never infer runtime acceptance from a static review. A missing or changed source at launch stops the reservation before Crew starts. Existing untyped waits require new evidence or a distinct scope request.

## Consequences

Runtime checks remain subject to their original permissions. Crew should continue independent authorized checks when one fails. Dependencies on the failed check remain blocked. This mechanism cannot collect new runtime data or approve external effects. Static review currently supports one tracked source or fixture in a single Git worktree.
