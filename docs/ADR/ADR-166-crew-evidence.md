# ADR-166 Crew verification evidence

**Status** Accepted

**Date** 2026-12-28

## Context

Crew records the execution after the verifier finishes. Configured checks can
block a card. Inherited checks run on a private copy and leave approval and Git
permissions unchanged. Both produce evidence for the same learning pipeline.

## Decision

Resolve each execution after capture. At startup, revisit ungraded executions
with saved reports in batches. Never rerun historical commands. Match the
execution to its issue, project, workspace and report. Check revision metadata
and honour repository permissions for inherited reports. A confirmed failure
in a configured gate can also mark the process as failed.

Record a verdict only for complete, consistent checks. Treat ambiguous command
errors as inconclusive for learning. Keep the original gate behaviour. Use the
revision guard on the existing verdict writer so that a manual correction or
clear survives recovery. Reuse the existing feedback queue and attribution
rules from ADR-165. One run can contain many tool calls.

## Consequences

The dashboard groups runs by project and issue, with the latest matching run
first. Counts describe individual runs. Missing evidence requires no action.
You can inspect each check or correct a result manually. The dashboard omits
raw logs. A failed check without a reliable failure signal can still block a
configured gate without lowering a model's score.
