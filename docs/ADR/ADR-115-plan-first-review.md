# ADR-115 Plan-First review across Captain and Crew

**Status** Accepted
**Date** 2026-12-17

## Context

Plan mode can outlive a conversation. A read-only planner can describe a
proposal in chat even when it cannot write a file. A second workspace linked
to the same issue still inherits the issue's planning restrictions.

## Decision

The host captures native plan presentations and explicitly framed final
Markdown for a planning issue. It stores the canonical artifact from ADR-052
and records the workspace, execution, base commits and SHA-256 digest in
issue metadata. Captain, Crew and the workbench fetch that revision on demand.

An explicit local review action checks the revision and execution holds.
`GET /issues/{id}/plan-review` returns the verified revision alongside checkout
preflight status (`ready`, `base_changed`, `branch_changed`, `dirty_worktree`,
`git_unwritable`, `missing_base`) so owners see mismatches before clicking
approve. `POST /issues/{id}/plan-review` (with `x-hivekanban-owner-action:
plan-review`) supports `approve` and `replan` with an optional owner decision
or revision `note`, plus explicit owner `disable` when no execution is active.
Approval starts a fresh executor in the linked workspace and session.
Re-planning retains read-only restrictions. Old unversioned plans require
re-planning. Review does not grant isolated execution under ADR-096 or any
remote operation. The request header distinguishes the UI action from
ordinary requests. It provides no authentication on this local API.

## Consequences

A stale client cannot approve a replacement plan. A failed dispatch attempts
to restore the prior workflow if the decision still owns the transition.
Git preflight verifies host access. Executor sandbox restrictions still apply.
