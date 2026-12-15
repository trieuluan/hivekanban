# ADR-100 Captain and Crew use executor profiles

**Status** Accepted
**Date** 2026-12-16

## Context

Project-specific verification, one-shot grants and classification of owner messages had become shared launch requirements. They could prevent an unrelated worker from preparing a prerequisite. A default read-only Captain could also mistake a role restriction for a missing tool.

## Decision

Captain interprets owner messages, chooses tools or delegates, and reviews evidence. Crew uses the configured executor and project instructions. Project-specific scripts, validation, credentials and recovery belong with the project. HiveDeck no longer operates a project test runner. This supersedes the execution flows in ADR-096, ADR-098 and ADR-099.

Use the executor profile on startup and restore. Preserve explicit permission modes on follow-up. Selecting Captain alone neither forces Auto nor removes the shell. Plan mode and pending approvals still constrain work. Keep project boundaries, Owner holds, configured budgets, Git review controls, concurrency checks and bounded review receipts. A review or wake-up supplies context and never grants permissions.

An executor with shell access can act outside the board API. The profile and host determine actual access. Natural-language constraints guide the agent and do not sandbox commands. Use restricted credentials or a sandbox for workloads requiring technical isolation.

## Upgrade

Keep previously applied migrations unchanged. Migration 20261216000007 checks for unresolved runs and pending cleanup before archiving results. A failure rolls back the migration. Resolve outstanding operations with the previous version before upgrading. Do not replay an uncertain operation. Keep historical journals for audit. Archived evidence does not dispatch work.

Previously limited assignments and explicit pauses become holds. The project Captain inbox offers a token-bound release for the specific issue. Releasing a hold does not replay the old action. Check the selected profile before resuming. The local API assumes a trusted single-user machine.

## Verification

Run the server, services, local deployment, MCP and executor library tests and the web-core suite. To verify an upgrade on a copy, set HD_BOARD_READONLY, HD_PARENT_CARD and HD_CHILD_CARD and run the ignored server test archived_evidence_survives_upgrade. It copies the database into a temporary directory and checks terminal states, linked evidence, review eligibility and SQLite integrity.
