# ADR-136 — Short references for Captain plan decisions

**Status** Accepted
**Date** 2026-12-20

## Context

A Captain copied only 56 of 64 revision characters during review. Repeating that request kept the plan pending. Review receipts rotate when the host sends reminders.

## Decision

Use `plan_workflow.review_ref` from `get_issue` or the plan notice for either `endorse_plan_for_owner` or `request_plan_revision`. Older clients can still send the full `revision`. Supply exactly one key. The MCP bridge sends either value in the existing HTTP revision field so older servers reject an unfamiliar short key even on the replan path.

The server derives `pr_` plus 16 hexadecimal digits from the issue, workspace, execution, full revision, repository bases, round count and decision ID. It recomputes the reference at decision time. No lookup table or new permission is required. Owner approval still requires the existing full revision and checkout checks.

## Retry behavior

A reminder leaves the reference valid. A failed dispatch that restores the prior workflow restores its reference. A successful replan changes the reference even for identical text. A handled or mismatched request returns a conflict without another transition. Read the current issue and inspect any replacement plan before submitting a new decision.
