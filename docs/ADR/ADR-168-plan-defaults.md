# ADR 168 — Native Plan defaults and routing preview

Status — Accepted

Date — 2026-12-28

## Context

Users can already have a custom Plan preset or an unchecked preset named PLAN. A fixed model on DEFAULT can otherwise prevent automatic planner routing.

## Decision

After merging saved overrides, use the executor's native Plan capability to add a virtual planning preset when none is marked. Reuse an existing PLAN with its saved options and enforce native Plan restrictions. Generate PLAN from DEFAULT without the model only when no PLAN exists. Persist a generated preset only when customized. A saved custom preset is independent of later DEFAULT changes.

Use the same model precedence, role selection, live catalog and transport logic for the settings preview and for launches. Show the route and backup for new runs. An explicit request, an existing session or runtime provider availability can change the outcome.

## Consequences

No migration writes on startup. Direct connections remain direct. An executor adding native Plan support must round-trip the Plan flag and pass the executor coverage test.
