# ADR-161 Interrupted Full-auto replay recovery

**Status** Accepted

**Date** 2026-12-27

## Context

A provider or CLI interruption can leave a project at five paid reservations
with only four completed votes. A new reservation would delay the decision
and reusing an unrestricted trial could evade the request cap.

## Decision

Retry eligible transport interruptions at most twice using the original trial
ID, issue, reference, test, grant and reservation timestamp. Claim an
interrupted row atomically before considering a new slot. Require a unique
recorded source and rerun preflight. The rolling 24-hour reservation must
still be valid. A stale running trial becomes interrupted after an hour
without progress. If a crash precedes the first request, release the
unpaid reservation so normal selection can run preflight again. A changed or revoked grant cannot resume the job.

Charge every request before sending it. Enforce cumulative limits of 40
requests per Codex arm and 80 per pair, or 10 total for a bounded agent.
Older trials have only a cumulative stage counter. For a recognized Codex
interruption, charge the old total as the conservative upper bound for each
arm and keep the actual total separately. Do not retry failed verification,
a model switch or a scope violation.

Save completed arm metrics, steps, verification rows and resolved model.
Match the fingerprint of the execution, snapshots, instructions, model,
files and images before reuse. Discard interrupted container state and
restart the missing arm from the original input. A legacy trial without
a checkpoint needs both arms again. Send comment heartbeats on the local
Responses stream while the upstream reply is buffered.

Commit the final report and single vote in the same transaction. Keep the
existing promotion and exposure-based rollback rules. Show the total
reserved requests and the subset used for scoring.

## Consequences

A recovery consumes no new daily pair slot. New model requests may incur
charges. Compare completed work only, excluding interrupted requests from
efficiency metrics. The saved checkpoint contains no source or raw model
conversation. Recovery does not resume a live shell or its transient edits.
