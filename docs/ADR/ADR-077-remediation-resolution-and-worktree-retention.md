# ADR-077 — End exhausted checks with one decision and retain active worktrees

Status — Accepted, 2026-12-14

## Context

A reserved external turn may stall before launch. A completed turn may leave setup unresolved. Repeating a check or asking for the original scope again does not establish isolation. A separate checkout or database alone cannot establish exclusive ownership of an external resource. Removing a mounted checkout can also make a service impossible to restore.

## Decision

A stopped external investigation receives one final Captain synthesis from existing evidence. The normal tick budget still applies. No additional Crew turn is allocated. Pending notices use the existing version and delivery counter. The upgrade requeues only unpaused stopped external decisions. A delivered notice does not receive the two-minute reminder. If the Captain fails to report, the finding stays stopped.

A session-bound await_evidence report saves the cause, next action and observable wake condition once. It preserves the grant, original evidence, run version and attempts. The wake condition is human-readable data. It is never executed or periodically polled. Fresh setup proof can release a reserved turn. A spent turn requires fresh acceptance proof or a new decision for a changed scope. The owner may also authorize one offline continuation under the following conditions.

### Owner renewal of a stopped investigation

Once a completed external turn has a final setup or isolation resolution, the owner may explicitly renew the offline portion of that task from Captain or the original Crew workspace. Closing the dialog leaves the review parked. Chat, reminders and the scheduler cannot approve renewal. Pending reviews, concurrent work, service changes, external waits and unspent grants remain locked to their existing flows.

The server checks the original session, finding version and completed run in a write transaction. It archives the resolution on that run, records the owner decision and issues a single local turn. The prior scope and the remaining step shown at confirmation are untrusted context only. The local launch replaces the Captain prompt. Even read-only access to a shared local database is outside this scope. The turn carries no external permissions, recovery, worker switching or automatic extension. Existing local execution restrictions apply. Fresh passing acceptance evidence is still required. A broader task follows the separate scope expansion process.

An expanded permission request after exhaustion needs changed evidence and a concrete alternative. Service changes require impact, restore and verification instructions, a running local container identity, matching start time, existing bind sources and a local image with matching OCI revision. Recheck at approval and launch. The checks establish prerequisites only. They cannot prove rollback succeeds or authenticate code supplied by a mutable mount. Text matching is a secondary check and cannot replace executor isolation.

Before removing a worktree, inspect local Docker bind sources including stopped containers. On Unix also check open files and working directories via lsof. Preserve the tree when a configured probe fails. Propagate cleanup errors and avoid deleting a parent after a child fails. Never stop a service to make cleanup succeed.

### Scope proposals after a local stop

When you request a different permission boundary after a local review closes, Captain checks `can_propose_scope` on the original session. A completed, reviewed local turn can support one versioned `scope_expansion` with changed evidence, a distinct scope and a pause option. Explicit pauses, active work, dropped runs and scheduled waits remain closed to this transition.

HiveDeck archives the prior evidence and offline receipt, preserves the completed run and presents a new Owner decision. A proposal grants no turn. Approving the external scope starts fresh preflight. Historical offline checks remain visible for comparison and cannot authorize work under the new scope.

### Coordination after an external wait

A reviewed one-time turn can also support a proposal when its last outcome was `waiting_external` and its scheduled checks ended in `external_blocked`. The same session, version, evidence and approval checks apply. Pending checks and explicit Owner pauses remain ineligible.

Captain reads `coordination` and `next_action` from the current finding. A reservation becomes `dispatched` only when a running Crew process is recorded. The launch path still checks the queue and scope. During investigation, a structured `TOOL_UNAVAILABLE` result stops further automatic probes on that decision immediately. A reserved grant stays reserved. Captain records the missing observation and resume condition once. Older findings retain their recorded state.

## Consequences

These probes observe the selected local Docker endpoint and processes visible to the caller. They do not lock out new users of the directory. A missing CLI, offline daemon, unavailable lsof or slow scan can defer cleanup. Windows has Docker checks only. Some manual removals still use background cleanup after a database deletion, so a late failure can leave an orphaned directory. A retained tree is preferable to losing a runtime dependency.

## Client compatibility

The final synthesis has its own MCP tool, `remediation_await_evidence`, with required scalar arguments. This avoids relying on a client to discover an optional nested object inside a general report. Clients that have cached an older tool list can submit the same three fields as an explicit JSON string in the evidence field of an await_evidence report. Both routes validate the same session, version, decision and stop state. Neither route interprets natural language as permission. Migration 07 makes an unanswered final notice eligible once on upgrade. Completed resolutions and paused grants are unchanged.
