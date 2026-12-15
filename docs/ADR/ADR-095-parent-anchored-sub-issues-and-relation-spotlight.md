# ADR-095 — Parent-anchored sub-issue escalation, semantic relation chips, and Kanban Spotlight

- **Status**: Accepted
- **Date**: 2026-12-16
- **Relates to**: ADR-022 (issue hierarchy integrity), ADR-085 (sub-issue stacked lifecycle), ADR-086 (task origins and independent verification)

## Context

Prior Kanban UI behavior caused four compounding UX problems when managing Captain + Crew issue chains:

1. **Duplicate & contextless child surfacing**: When the `Issue con` filter toggle was off, sub-issues awaiting Plan approval, In Review, or Owner input (`useKanbanFilters.ts`) popped out onto the main board as independent top-level cards with only a small `↳` indicator and no parent link. Meanwhile, the parent card in the same or adjacent column still rendered its own collapsed sub-issue counter (`0/1 issue con`), inflating column counts and duplicating cards when expanded.
2. **Colliding `↳` glyphs & opaque compact badges**: `↳` was used simultaneously for parent/child sub-issues and `TaskOriginLinks` (`↳ Từ <KEY> · Nghiệm thu`), while compact `RelationshipBadge` pills stripped directional text (`🚫 BOTT-16`), provided no target status or hover preview, and were non-interactive on cards.
3. **Redundant manual key prefixes**: Because parent and origin relationships were visually weak, Captain and users prefixed titles with `BOTT-132 · ...` or `BOTT-127: ...`, causing visual repetition once badges were present.
4. **No cross-column dependency overview & flat List view**: Complex workflows spanning `Todo`, `In Progress`, and `In Review` had no quick way to trace upstream/downstream dependencies on the Board, and `IssueListView` rendered flat rows without parent→child nesting.

## Decision

### 1. Parent-anchored sub-issue escalation (A1)
- Update `useKanbanFilters` (via `doesSubIssueNeedAttention`) so sub-issues remain nested inside their parent whenever `parent_issue_id` exists in `issuesById` and `showSubIssues` is off (falling back to top-level surfacing only for urgent orphans missing a parent record, or when searching / viewing a dedicated Sub-board).
- Upgrade `KanbanCardContent` and `KanbanContainer` to render a segmented sub-issue progress bar (`done` / `urgent` / `running` / `idle`), an amber `⏱ N chờ duyệt` badge when any child needs attention, and **auto-expand urgent sub-issues inline inside the parent card** with direct `Xem & Duyệt Plan` / `✓ Duyệt Plan` controls.
- When sub-issues are shown as standalone cards (e.g. search or `showSubIssues` on), render a clickable parent breadcrumb chip (`↳ <PARENT_KEY> ▸`).

### 2. Semantic relation taxonomy, hover preview tooltips, and prefix de-duplication (B1)
- Create `RelationPreviewTooltip` (`packages/ui`) and enrich `resolveRelationshipsForIssue` with target `title`, `statusName`, and `isResolved`.
- Distinguish blocking directionality in `RelationshipBadge`: `Chờ <KEY> · <Status>` / `<KEY> ✓` for `blocked_by` vs. amber `Mở khóa <KEY>` for `blocks`, with click-to-jump isolation (`stopPropagation`) and hover preview cards showing workspace telemetry and diff stats.
- Reserve `↳` for parent→child hierarchy; update `TaskOriginLinks` to use distinct icons and labels for verification (`Nghiệm thu từ ...` / `Nghiệm thu → ...`) and follow-up (`Tiếp nối ...`) splits with hover previews.
- Add `stripRedundantIssuePrefix` to remove redundant leading `<KEY>:` / `<KEY> ·` prefixes at display time only (without mutating persisted `issue.title` in SQLite).

### 3. Hover / pin Kanban Spotlight with SVG Bezier overlay (B2)
- Add `computeKanbanSpotlight` and `KanbanSpotlightOverlay` (`packages/web-core`):
  - Hovering a connected card (`120ms` intent delay, suppressed during drag and on mobile or isolated cards) highlights 1-hop neighbors + inline children; clicking the `🔦` pin button on a card expands a multi-hop cluster (depth 3, max 14 nodes) dismissible via `Esc` or the header chip.
  - Unrelated cards dim smoothly (`opacity-30`), connected cards receive semantic role badges and rings, and smooth SVG cubic Bezier arrows connect visible nodes across columns.

### 4. Hierarchical Tree List View
- Extend `IssueListView`, `IssueListSection`, and `IssueListRow` with optional `getSubIssuesForIssue`, `renderIssueExtraBadges`, and `onRelationshipClick` props so root rows remain `@hello-pangea/dnd` draggables while child issues nest indented beneath their parent (`├─` / `└─`), auto-expanding when urgent.

## Consequences

- Zero SQLite schema or Rust backend changes are required; existing `parent_issue_id`, `issue_relationships`, `task_origin`, and `plan_workflow` metadata power the full UI.
- Board column counts accurately reflect independent root tasks while keeping blocked/awaiting-plan child work immediately actionable inside the parent card.
- All new UI props remain optional so other callers of `KanbanCardContent`, `RelationshipBadge`, `TaskOriginLinks`, and `IssueListView` remain backwards-compatible.
