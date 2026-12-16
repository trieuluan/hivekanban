# ADR-103 — Rolling 24-hour token budget telemetry

**Status** Accepted

**Date** 2026-12-16

## Context

HiveKanban already meters execution usage in `remediation_usage` and enforces rolling 24-hour soft caps (`captain_tokens`, `crew_tokens`, `card_tokens`) via `usage::recent()`, excluding `cache_read` tokens from budget consumption. However, the UI only exposed limit configuration under Settings (`CaptainSettingsSection`) and had no visibility into live consumption, remaining headroom, hourly burn, model attribution, or when rolling limits release capacity.

## Decision

1. **Single source of truth for telemetry (`usage::project_snapshot`):**
   - Extend `remediation_usage` with a nullable `model` column (`20261216000010_remediation_usage_model.sql`) populated from `ResponseUsageSnapshot.model` on proxy ticks and from CLI `result`/`modelUsage`/assistant events on completion.
   - Compute all project counters (`captain`, `crew_total`, `project_total`, per-`issue`, `models`, and 24 `hourly` buckets) from the exact same rolling 24-hour window (`input + output + coalesce(cache_write, 0)`, ignoring `cache_read`) as `usage::recent()`.
   - Deduplicate executions by ID so single-card Captain turns (`captain_turns.issue IS NOT NULL`) contribute to `card_used_tokens` without being double-counted in `project_total = captain + crew_total`.
   - Expose `GET /api/projects/{id}/token-usage` wrapped in `ApiResponse` on `/api/*`.

2. **Adaptive Cockpit UI without clutter when unlimited (`= 0`):**
   - **Captain Header & Dock (`ProjectCaptainColumn`):** Display progress bar, `%`, remaining budget, and release ETA when `captain_tokens > 0`; display a compact single-line telemetry readout with an `Unlimited` badge and no empty progress bar when `captain_tokens = 0`.
   - **Crew Kanban Cards (`KanbanCardContent` / `KanbanContainer`):** Hide the block entirely when 24h usage is `0`; render a single compact telemetry pill (`24h: 77,7K` or `24h · Crew ... · Tổng ...`) when both card limits are `0`; render per-scope ratios and threshold-colored bars (`80%` warning, `95%`/`100%` critical/exhausted) whenever limits are set (including partial limits).
   - **Project Dashboard (`ProjectTokenUsageDialog`):** Show threshold alert banners (`80%`, `95%`, `100%`), KPI cards (including ignored `cache_read`), 24-hour rolling hourly chart highlighting the oldest buckets releasing soon, per-issue and per-model breakdowns, and a direct jump to the Captain Token Budgets settings tab.

## Consequences

- Operators monitor Captain and Crew burn directly on the board without opening Settings, and numbers match enforcement checks exactly.
- Historical executions created before migration `20261216000010` have `model = NULL` and fall back to `executor_action` / `session.executor` labels until new runs record model identifiers.
