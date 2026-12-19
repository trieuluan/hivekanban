# ADR-116: Two-Stage Captain & Owner Plan-First Review

- **Status:** Accepted
- **Date:** 2026-12-17
- **Supersedes / Extends:** [ADR-115: Revision-Bound Plan-First Review](ADR-115-plan-first-review.md)

## Context

Under Plan-First V1 (`ADR-115`), every proposed `plan.md` went straight to `awaiting_approval`, locking the bound workspace against follow-ups (`reject_pending_plan -> 409 Conflict`) and triggering Owner notifications on every draft:

1. **Captain ↔ Crew Replan Deadlock:** Neither Captain (`run_session_prompt` / `steer_session`) nor Owner typing in Crew chat could request plan revisions without hitting `409 Conflict`; only the single modal button (`POST /api/issues/{id}/plan-review`) worked.
2. **Stale Snapshot Hash on `ExitPlanMode` Denial & Overlapping UI Trays:** Denying an active `ExitPlanMode` / `codex.plan` approval inside the session left the older snapshot hash locked while `PlanReview`, `PendingApprovalTray`, and Workbench bars overlapped and caused `409 Conflict` when approved from the tray.
3. **Unlocked Follow-up & Queue Gaps:** `remediation::live_blocked` conflated `boundary.planning` with owner holds, dropping mid-turn `steer` and losing queued items if follow-up spawn failed; `decide_plan` passed `fresh: true`, wiping `--resume` context across plan iterations.
4. **Over-broad `planning_crew` Sandboxing:** Stripping all MCP servers/skills and blocking `Agent`, `Task`, `WebFetch`, `WebSearch`, and `mockup.html` authoring prevented high-quality frontend planning and visual mockup verification (`hivekanban-preview`), while `plan_first::markdown` rejected legitimate trailing text.
5. **No Captain Pre-Review Stage:** Standalone cards with active Captains never woke Captain for an initial technical check before disturbing the Owner, forcing the Owner to catch obvious edge cases or relay feedback manually.

## Decision

1. **Four-State Lifecycle (`planning` → `captain_review` → `awaiting_approval` → `approved`):**
   - Plans enter `captain_review` when the project has an active Captain. Existing review rounds stay gated. Projects without a Captain retain the direct Owner workflow.
   - During **`captain_review`**, desktop notifications (`notifications::board`) and the Owner `Needs You` attention group stay silent; DB trigger `captain_issue_plan_review` queues a `reason='plan'` notice in `captain_reviews` (even on standalone cards and even while Crew's `ExitPlanMode` process is parked running).
   - Captain reviews `plan.md` (and any `mockup.html`) and uses MCP tools on `POST /api/issues/{id}/captain-plan-review`:
     - `request_plan_revision(issue, revision, feedback)`: stops any parked `ExitPlanMode`, increments `captain_rounds` (hard limit `2`), records `captain_note` / `captain_note_kind = 'revision_requested'`, transitions to `planning`, and resumes Crew (`--resume` / `thread_fork`) in read-only Plan Mode.
     - `endorse_plan_for_owner(issue, revision, note)`: promotes `captain_review` to `awaiting_approval` with `captain_note` / `captain_note_kind = 'endorsed'`, notifying the Owner once.
   - A 120-second timeout marks the review as delayed. Neither elapsed time nor exhaustion of two automatic revisions counts as endorsement. Revision feedback is still available while the approval action stays disabled.

2. **Conversational Replan & Session Context Preservation:**
   - The main Crew chat composer stays unlocked on the **bound** plan workspace during `captain_review` and `awaiting_approval` (remaining write-locked only on secondary workspaces).
   - `POST /api/sessions/{id}/follow-up`, queue submission, and queue steering route bound-workspace messages through `prepare_plan_follow_up`, stopping parked `ExitPlanMode`, enforcing `PermissionPolicy::Plan`, and reopening `planning` without burning `captain_rounds` for Owner UI chat or Captain Owner-chat turns (`is_owner_chat_turn`), while distinguishing unattended MCP calls via `x-hivekanban-mcp-workspace` / `x-hivekanban-mcp-caller`.
   - `follow_up` preserves `CodingAgentTurn::find_latest_session_info` (`--resume` / `thread_fork`) for chat and plan revisions, even when they start a fresh OS process, and `QueuedMessageService::requeue_front` prevents dropped messages on failed spawn/steer.
   - Denying an in-session `ExitPlanMode` / `codex.plan` approval via `POST /api/approvals/{id}/respond` invokes `reset_for_denied_exit_plan` so the revised turn publishes a fresh snapshot.

3. **Read-Only Exploration & Mockup Authoring:**
   - Crew submits paired `hive-mockup` and `hive-notes` fenced blocks inside the plan. The host writes fixed filenames in the linked artifact directory. A manifest binds the design to the plan revision. Design cards require both files at endorsement and approval. Worktree permissions stay read-only.

4. **Security & Authority Invariant (`ADR-115` Preserved):**
   - Captain **cannot** approve code execution (`approved`) or resolve plan gates via `resolve_review(accept_read_only)` or raw `PATCH /v1/issues/{id}`.
   - Only explicit Owner actions on `POST /api/issues/{id}/plan-review` (`x-hivekanban-owner-action: plan-review`) can transition a verified `awaiting_approval` snapshot to `approved`.

## Design approval and implementation (2026-12-18)

Owner approval from Captain or Crew selects the planner by default and retains its model when available. The Owner can explicitly select another executor. Store that choice with the approved revision and reject conflicting dispatches while the approval applies. Antigravity requires Auto mode. Reject incompatible supervised requests without changing the permission policy.

Start implementation in a fresh agent conversation in the existing worktree. Pass the complete approved plan and references to design artifacts so planning-only instructions do not carry over. Changing executor creates a separate UI session. Reject incomplete tool previews before publishing a snapshot. Approval covers local implementation only. Merge, push and deployment still require separate authorization.

Show implementation as unverified when there is no evidence of source changes. A finished agent turn and a completed design checklist alone cannot establish delivery.

## Consequences

- **Positive:** Captain catches gaps autonomously (up to 2 rounds) before surfacing a single vetted plan with a concise assessment note; Owner never hits 409 deadlocks when revising plans in Crew chat or Workbench; no stalled cards if Captain stops.
- **Trade-offs:** Adds SQLite triggers/views migration (`20261217000002_captain_plan_review.sql`) and MCP caller header detection for follow-up round accounting.
