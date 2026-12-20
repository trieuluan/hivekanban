# ADR-138 — Owner choices in Plan-First review

**Status** Accepted

**Date** 2026-12-21

## Context

Captain and Crew offer several ways to approve the same plan. Free text alone makes it easy to omit a decision or mix alternatives from different drafts.

## Decision

Plan-First asks every planning executor to describe alternatives in the visible plan and optionally include a single JSON comment on the first line of the plan body.

```markdown
<!-- hivekanban:choices [{"label":"Palette","options":["Neutral","Warm"],"required":true,"recommended":"Warm"},{"label":"Extras","options":["Icons","Motion"],"multiple":true}] -->
# Plan
```

The host derives groups from the verified Markdown. The existing revision covers the declaration. Each group defaults to optional, single selection. Recommendations never select an option automatically. The client sends one array of zero-based option indices per group alongside the reviewed snapshot and the free-text note. The server validates the indices and builds the decision note from the reviewed labels before dispatch. Only approval requires every mandatory group. Replanning accepts partial choices as feedback.

The modal and Workbench share in-memory edits for the issue, workspace, execution and revision. Successful dispatch clears the draft. A failed dispatch permits retry. A new execution starts with a blank draft even when the plan hash repeats.

## Consequences

No database migration is needed. Missing or malformed declarations preserve free text. A single unambiguous legacy comparison table may offer optional shortcuts. Older clients can still review legacy plans. A new plan with mandatory choices needs an updated review client.
