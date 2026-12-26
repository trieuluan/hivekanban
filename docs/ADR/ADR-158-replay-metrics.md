# ADR-158 Agent replay metrics

**Status** Accepted

**Date** 2026-12-26

## Context

Two agents may pass the same verification with different runtime, cost and
repair effort. ADR-157 originally required at least one additional pass.

## Decision

Keep the original test improvement path. A lost pass or a new blocker in B
rejects the proposal. Keep the existing grant, generated guidance allowlist,
distinct tasks and commits, pinned model, and post-activation rollback rules.
Alternate which arm runs first across scored pairs. A always uses current
guidance. B always uses the candidate.

For a second path, require both arms to pass verification on all five cards.
For each measure, score the improvement as 100 × (A − B) / max(A, B), or zero
for equal values. Round each pair's weighted sum to the nearest point.

| Measure | Weight | Definition |
| --- | --- | --- |
| Tokens | 20% | Input including cached tokens, plus output including reasoning |
| USD | 20% | Reported cost or reference estimate for the resolved model |
| Time | 25% | Wall time from arm setup through fresh verification and cleanup |
| Revisions | 15% | Changed snapshots after the first edit |
| Warnings | 20% | Newly added debug logging or unfinished work markers |

Every pair needs comparable costs, no additional warnings, scores of at least
−20 each for tokens and cost, and at least −25 for time. Require at least three
pairs scoring 5 or more and a mean score of at least 5 across the five.
A missing report, missing usage, missing price or mixed estimate and reported
cost cannot support efficiency promotion. Historical records remain readable.

The meter uses per-request rates, including cache and context tiers. Use
HiveDeck's price settings or supply an optional server override in USD per
million tokens keyed by the resolved model. For example, set
`HIVEDECK_REPLAY_PRICING='{"provider/model":{"input":2,"cached":0.1,"output":10}}'`.
Complete provider-reported USD takes precedence. Estimates represent reference
value and can differ from subscription charges. No billing database is required.

## Consequences

HiveMind shows arm order, counters and scores under Benchmarks. Codex checks
file snapshots at request boundaries and at completion. Several writes in one
turn count as one batch. The bounded agent counts tested edit batches.
Static checks inspect added lines for common conflict markers, debugger
statements, skipped tests and suppression directives. These are blockers.
Line counts are diagnostic. Passing the selected suite and these checks
does not establish general correctness or maintainability. Cache warmth and
provider latency can still affect five-pair samples. The rollback trigger
continues to use consecutive verified failures on distinct exposed cards.
