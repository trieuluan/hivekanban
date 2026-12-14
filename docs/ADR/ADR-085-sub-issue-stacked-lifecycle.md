# ADR-085 — Sub-issue stacked lifecycle, status/git preflight guards, and live telemetry

- **Status**: Accepted
- **Date**: 2026-12-14
- **Relates to**: ADR-022 (issue hierarchy integrity), ADR-055 (persistent git confirmations), ADR-082 (captain review)

## Context

Issue hierarchy (`parent_issue_id`) previously existed only at the Kanban layer, while Git workspace branching (`create_and_start_workspace`, `lineage.rs`) and Git merge/ship endpoints (`workspaces/git.rs`) operated strictly per-issue or per-workspace:

1. Creating a workspace for a sub-issue always defaulted to the repo root branch (`main`) even when the parent issue had an active feature workspace branch, hiding parent changes from the child and creating cross-branch conflicts.
2. Parent status guards only blocked terminal moves (`Done`/`Cancelled`) while allowing parents with running or unmerged sub-issues to sit in `In Review` — and creating/reopening a sub-issue did not demote an `In Review` parent back to `In Progress`.
3. Git merge/ship endpoints (`merge_workspace`, `ship_issue_workspaces`, `ship_workspace`) did not verify that sub-issues were closed, allowing a parent card's incomplete branch to be merged into `main` and archived while the subsequent Kanban move to `Done` failed with `400 BadRequest`.
4. Sub-issue cards on the Kanban board and Issue Detail Panel did not surface live workspace telemetry, diff counts, or target branch origin, and duplicated `blocked_by` pills when a card also linked its sub-issues as blockers.

## Decision

### 1. Sub-issue base branch resolution (`SubIssueBaseMode`)
- Add `SubIssueBaseMode` (`auto` [default], `parent`, `root`) to `CreateAndStartWorkspaceRequest` and MCP `start_workspace` (`base_from`).
- When a linked issue has `parent_issue_id` and `base_from` is `auto` (and the repo is not `__direct__`), if the parent issue has a single unmerged active leaf-tip workspace on that repo and the caller supplied empty or root default target branch, automatically base the child workspace on the parent workspace's branch.
- `parent` enforces branching off the parent's active tip (returning `400` if missing or ambiguous); `root` keeps the repository's root default branch for independent prerequisite tasks.
- When a child workspace targets an active branch of its parent issue, prepend a `<!-- vk:parent-branch-context -->` hint to the Crew kickoff prompt so the agent preserves parent work already present in the worktree.
- Extend `WorkspaceLineageNode` with `parent_issue_id`, `target_workspace_id`, `target_workspace_issue_id`, and `target_workspace_issue_key` so cross-issue child→parent relationships are visible across backend, MCP, and UI.

### 2. Parent status gating and auto-demote
- Extend `validate_sub_issues_closed_for_status` in `local_kanban.rs` (and `subIssueDoneGuard.ts` on the frontend) to block moving a parent with unfinished sub-issues into either `In Review` or non-cancelled terminal (`Done`) columns, while permitting moves to `Cancelled`.
- Whenever an unfinished sub-issue is created under, reparented to, or reopened under a parent currently in `In Review` or non-cancelled `Done`, automatically demote the parent back to the project's work-in-flight (`In Progress`) column.

### 3. Git preflight guards, child→parent merge safety, and batch merge
- Enforce `validate_no_open_sub_issues_for_issue` / `validate_no_open_sub_issues_for_workspace` inside `preflight_merge_workspace`, `preflight_ship_issue`, and `ship_workspace` so Git merges cannot succeed while sub-issues remain open.
- Before merging a child branch into a target branch owned by another active workspace (the parent's worktree), verify the parent workspace has no running coding agent and no uncommitted tracked changes (`WorktreeDirty`), preventing squash-merge corruption or opaque CLI failures.
- Automatically commit pending changes and rebase (`behind > 0`) on `execute_merge_workspace_authorized` so sequential child→parent merges succeed cleanly without failing on `BranchesDiverged`.
- Reject accidental `push=true` / `PushTarget::TargetBranch` targeting an internal parent workspace branch (`vk/...`), reserving remote pushes for root branches.
- Add `POST /api/issues/{id}/merge-ready-sub-issues` to sequentially rebase, squash-merge, archive, and mark `Done` all `In Review` sub-issues targeting a parent's workspace branch.

### 4. MCP surface, Git confirmations, and Captain orchestration
- Enrich MCP `list_issues` (`sub_issue_count`, `open_sub_issue_count`) and `get_issue` (`parent_context`, `sub_issue_gate`, and per-sub-issue workspace/branch metadata) plus `start_workspace` (`base_from`, `resolved_target_branches`).
- Surface `destination_kind` and `destination_issue_key` in `PendingGitConfirmation` summaries and Captain wakeup messages so child→parent merges are clearly distinguished from root merges.
- Update `captain_loop/reviews.rs` and `assets/captain/captain.md` so Captain respects `sub_issue_gate`, defaults sub-issues to `base_from="auto"`, avoids redundant parent↔child `blocking` edges, and runs final integration verification on the parent after the last sub-issue closes.

### 5. UI telemetry, diff visibility, and approval popovers
- Surface live executor/elapsed/context status, `+lines -lines` diff counts, target branch pills (`↳ <PARENT>` vs `← main`), and quick workspace/ship actions on both expanded Kanban sub-issue rows and `SubIssueRow` in the side panel, while hiding duplicate `🚫` blocking badges for direct children.
- Lock parent `InReviewApprovalPopup` (`🔒 Chờ N issue con`) with a shortcut to batch-merge ready stacked sub-issues, and label child popovers `Duyệt & Gộp → <PARENT>` with root push hidden when targeting a parent workspace branch.

## Consequences

- No SQLite schema migration is required; existing `parent_issue_id`, `workspace_repos.target_branch`, `merges`, and `captain_reviews` structures support the full flow.
- Stacked sub-issues isolate child work from `main` until all parts integrate cleanly on the parent workspace and pass final review/verification, at the cost of requiring the parent worktree to be idle and clean during child merge-in.
