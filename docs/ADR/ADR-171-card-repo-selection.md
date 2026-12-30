# ADR-171: Per-card repository selection

Status: Accepted
Date: 2026-12-30

## Context
A card workspace pulled in every repo of `PROJECT_REPO_DEFAULTS`. Projects now group several repos; a card rarely needs all of them.

## Decision
- Primary repo stored in `project_repos.is_primary`; listing is primary first, then link order.
- Card choice stored in `issues.extension_metadata.repos = [{repo_id, target_branch}]`. Absent: primary (split cards: source repo). Empty list: start blocked. Empty branch: project default.
- A selected repo no longer linked, or a missing folder or branch, blocks the start. Nothing is silently unticked.
- The automatic sibling-repo expansion is removed, including for path dependencies.
- MCP card tools read and write the choice; linking repos stays an owner action in the UI.

## Consequences
Cards relying on a sibling repo (path dependency) must tick it.
