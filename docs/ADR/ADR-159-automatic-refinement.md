# ADR-159 Automatic refinement of rejected guidance

**Status** Accepted

**Date** 2026-12-26

## Context

The Full-auto evaluator can reject a generated skill or project overlay after
a lost pass or insufficient improvement. The retained replay reports include
enough information to try a narrower instruction without sending more source
or test output to a provider for analysis.

## Decision

With Full-auto enabled, process each automatic rejection once, including
eligible prior decisions after restart. Only a regression or failure to improve
qualifies. Owner rejections, rollbacks and model switches do not qualify.
Require the original generated content, two distinct supporting failures and
all scored reports from the deciding round, linked to their recorded sources.
Skip a target that is already pending, active or disabled.

For each pair, count failing verification and new quality problems in B.
Prioritize verification, then quality. Otherwise require comparable pricing
and count penalties of at least five normalized points in each of three groups.
Try the most frequent group first, breaking ties in this order.

1. Token use or cost suggests reading a narrower context.
2. Wall time suggests grouping independent inspections.
3. Repeated edits suggest planning related changes together.

If there is no remaining penalty group, try a smaller patch scope. Stop on
incomplete evidence, repeated guidance or two revisions. These observations
are hypotheses. Cache reuse and provider load also affect measurements.

Only a fixed template and a known check name may become a proposal. The
diagnostic text, paths, model output and test output never enter the template.
Record the parent, strategy, depth and diagnosis in the same transaction as
the pending proposal. A unique parent prevents duplicate children. A terminal
row has no child. Keep the installed skill and rejected version unchanged.

## Consequences

Each revision competes against the usual baseline under ADR-157 and ADR-158.
Old votes never count for a new change. Replay can reuse historical cards, so
the result measures performance on those tasks and does not prove that it
generalizes. A new change shares the existing project quota of five started
pairs in a rolling 24 hours and uses no separate synthetic benchmark job.
Analysis and queuing are local even at the limit. The first inference still
requires an atomic reservation. Re-enabling creates a new grant without
restoring consumed slots. Stopping Full-auto pauses pending revisions.
An owner can reject one to end its chain.

Overview shows the budget, diagnosis and old and new guidance. Benchmarks
identifies revision numbers. History retains the decision and any stop reason.
