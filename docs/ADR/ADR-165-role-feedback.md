# ADR-165 Role-scoped Auto feedback

**Status** Accepted

**Date** 2026-12-28

## Context

The dashboard's keyless preview hid HiveMind calls. Captain sessions lack the issue binding used to learn from Crew verification reports.

## Decision

For a project sharing feedback through ADR-163, the local proxy derives Captain or Crew from the execution workspace. It replaces any caller-supplied role. The router associates attempts with the authenticated key and role. It retains the original task classification. Older calls without evidence remain unlabelled. The dashboard can aggregate these groups while inference keeps each group's history separate.

An execution contributes at most one verdict when every successful turn has an Auto receipt for the same model and port. Crew uses its existing verification or owner verdict. A completed Captain execution contributes an unknown verdict. Only the validated acceptance tied to that review turn, workspace, project and issue completion can promote it to pass. Reopening withdraws that signal. Captain feedback is separate from Crew skill learning.

Upgrade queues unsent verified results within the existing seven-day receipt window for projects still sharing. No transcript parsing or matching by model and time is used.

## Consequences

A model may accumulate many calls before receiving a quality estimate. Captain acceptance measures verified reviews only. General conversation and HTTP success do not establish correctness. Deploy the role-aware feedback endpoint before enabling the updated sender.
