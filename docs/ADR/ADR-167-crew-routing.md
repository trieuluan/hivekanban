# ADR 167 — Crew verification and routing

Status — Accepted

Date — 2026-12-28

## Context

The local board must keep watching Crew without running experiments or rating task outcomes. A profile name does not establish a model or a permission grant.

## Decision

Retire HiveMind jobs, APIs, skill overlays and feedback. Keep historical tables inert. Migrate local Git identity grants and opt-outs, and reuse an existing managed router credential only for previously authorized projects. Discovered checks are advisory. Project verification settings take precedence.

Resolve native Plan restrictions independently of the profile. One marked profile supplies the plan preset per executor. Otherwise use Default. Explicit turn models precede profile models, phase defaults and role routes. Operational routing excludes historical verdicts and exploration while retaining transport health and quota limits.

Store a per-project board checkpoint alongside watcher intent. Stage the observed board against a dispatched turn and advance it after process completion. Reviews still require separate evidence and acknowledgement. Preserve owner stops, budget limits, project boundaries and approvals. Back off after repeated failures.

## Consequences

Reconciliation is at least once. A crash between launch and staging may cause another assessment. A successful process exit does not prove task acceptance. Never infer permission to repeat a tool or Git operation from a notification.
