# ADR-069 Captain executor tiers and card rules

**Status** Accepted

**Date** 2026-12-13

## Context

Owner instructions in General settings duplicated phase routing and sometimes called for opening another worktree on failure. Older settings selected an executor per phase but the follow-up MCP tool always sent an empty variant.

## Decision

Keep tier preferences in the existing Captain policy with defaults for older files. The settings API lists profile names without profile contents. At Captain kickoff the MCP tool sends the linked card description and task estimates to the local dispatch endpoint. Explicit card directives take precedence over eligible economy work and then phase preferences. Manual calls without a phase retain their executor unless an enabled Captain card directive applies. A missing automatic FAST profile skips the economy tier. Explicit unconfigured variants require correction, except when planning instructions can substitute for PLAN.

The Captain checks context_policy to see the last profile and eligible escalation targets. A variant change on the same idle executor uses run_session_prompt. Cross-executor changes still use the bounded handoff path. Approval, verification and remediation gates remain in force.

## Consequences

The Captain supplies estimates, identifies design complexity, chooses handoff timing and requests the selected variant after handoff. Tag choice, review logs and design notes are instructions to the Captain. Existing cards are unchanged. Keyword matching flags possible conflicts in General and Captain settings without modifying owner text. A configured profile does not establish that a CLI is installed or authenticated.
