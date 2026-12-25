# ADR-150 Crew handoff after plan approval

**Status** Accepted
**Date** 2026-12-25

## Context

ADR-116 bound all implementation turns to the initial executor. ADR-067 could
stage a different Crew, then the launch failed and left an unused checkpoint.

## Decision

Keep the initial executor in the approval receipt. Allow another executor in
the reviewed workspace through a handoff staged after approval. Native review
can assess the work separately. Preserve the approved supervision policy.

Captain may use the existing handoff budget for a phase change, confirmed quota
exhaustion or repeated lack of progress. For a stall, Captain must inspect
evidence, explain the failed approach in the handoff and respect the escalation
setting. A completed turn alone does not establish a stall. Explicit card
directives take precedence when card overrides are enabled.

Serialise Crew launches in approved and handed-off workspaces. If the source
continues before delivery, retain the stale checkpoint for history, exclude it
from the switch count and require a fresh handoff.

## Consequences

Existing approvals keep their first executor. No new workspace, retry loop,
profile or router configuration is required. The Owner still controls plan
approval, holds, verification and release decisions.
