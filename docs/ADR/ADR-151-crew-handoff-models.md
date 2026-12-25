# ADR-151 Model selection on Crew handoff

**Status** Accepted

**Date** 2026-12-25

## Context

Changing executors can leave both sessions on the same model. ADR-148 handles
ordinary phase routing and ADR-150 permits switching Crew after approval.

## Decision

Record the Captain's reason on the existing checkpoint. Old checkpoints and
manual handoffs have no reason and retain their previous behaviour. Discover
models only for a handoff target on demand. The target's context policy lists
valid IDs. Captain may request one on the first turn. Recheck it before
dispatch and keep the checkpoint available if the selection is invalid.

Preserve Plan mode and explicit phase or profile settings. During stall or
quota recovery, compare the source turn's observed models with the target's
native catalogue or live HiveRouter combos. Prefer a different first model,
then a chain without overlapping fallbacks. Use known cooldowns on quota
switches. Respect router bypass and management restrictions. With no evidence
or viable alternative, keep normal routing. Revalidate a continued choice on
the same phase and profile. Leave ordinary phase changes on their own route.

## Consequences

The next turn uses the existing executor model override. Profiles and router
settings stay unchanged. A provider can still resolve an alias or fail over
to a previous model. Inspect the new turn's observed models to verify the
actual result. No background polling or extra model requests are required.
