# ADR-152 Independent HiveMind learning and optional Auto routing

**Status** Accepted

**Date** 2026-12-26

## Context

Crew already verifies configured checks and captures results in verification_reports.
A completed process or an acknowledged Captain receipt does not demonstrate success.
Extensions own the installed skill tree. A project may need additional guidance.

## Decision

Use HiveMind in the main sidebar. Select a project and enable recording for future
card executions. Use structured verification reports or an explicit Owner verdict.
Count separate issues. Only a fixed reference statement can become active without
review. A contradictory result revokes the generated fact. A tombstone prevents
reactivating a revoked fact from unchanged evidence. Two failed cards can suggest
a review skill. Owner approval is required for executable changes.

Project overlays are pinned to plugin, version, source digest, path and skill.
Append to a private run copy after existing filters. Unsupported adapters skip
them. The original Extensions files stay unchanged. Learned skills are scoped to
one project and reserved names starting with learned-. Approving a repository
script changes its future lifecycle behavior for every project using the repo.

Router integration is optional. Select an advertised auto/ policy in role routing.
To share results, configure a dedicated active Router key in the server environment
as HIVEDECK_ROUTER_API_KEY, enable Auto and feedback on the Router and opt in
per project. This key is used on that project's linked loopback proxy requests.
The server sends only structured corrections for a single linked Auto receipt.
It retries transient errors up to five times. Receipts expire after seven days.
Turning sharing off deletes queued receipts. No remote service is needed for
execution history, verification, memory resolution or review.

## Consequences

Only configured checks and explicit reports count. The history view is bounded
to recent runs. Native prompts and installed skills are never rewritten by
learning. Disable recording separately from revoking active guidance.

## Review workflow

1. Choose **HiveMind** in the sidebar and select a project. Enable recording.
2. Run cards with Crew verification or enter an Owner verdict. Check the
   evidence before accepting a suggestion. Two distinct failures can propose
   a change. A single enabled Crew skill matching the check family by name
   takes precedence over a new skill. Multiple matches require manual choice.
3. In **Skills**, inspect the original extension and its version. Review
   proposed text in the inbox. A changed source requires a fresh proposal.
   Check board, CLI and role eligibility before testing the next run.
4. Review Captain prompts and setup, cleanup or dev scripts separately.
   Script approvals affect the shared repository. Rollback checks the saved
   value before restoring it and cannot undo effects of commands already run.
5. Inspect **History & Rollback** to revert a change. Revoking a generated
   fact and disabling project recording are independent actions.

## Evaluation limits

Card statistics summarize verified results. See [ADR-153](ADR-153-isolated-hivemind-benchmarks.md)
for isolated synthetic comparisons of pending changes. No model
weights are trained. Outcomes from executions with multiple Auto receipts stay
local because attribution to one model would be ambiguous.
