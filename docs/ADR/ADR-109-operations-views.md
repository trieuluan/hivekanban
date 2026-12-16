# ADR-109 Desktop operations views

Status — Accepted

Date — 2026-12-16

## Context

A solo developer needs a cross-project view of outstanding decisions, resource
use and execution evidence. Card status, notifications and agent permissions
already have authoritative implementations.

## Decision

- Mission Control receives the same open-card projection as Captain attention,
  inside a single SQLite transaction. The UI applies the existing pending
  approval overlay. Terminal cards still count towards project totals.
- Resource Manager uses the workspace provider and an explicit single-workspace
  dry run. The existing Spaces flow owns cleanup and rechecks conditions.
- Model Intelligence groups non-dropped coding executions by reported model,
  source and relative hour, including executions without metering. Only
  recorded costs are added. The project budget remains a separate measure.
- Memory Health exposes metadata across projects. Scoped details use memory
  resolution, including inherited records and the budget overflow list.
- Project Playbooks store a pipeline ID and ordered stage IDs with optimistic
  concurrency per project. Applying a preset is explicit in both new-card
  composers. The normal pipeline renderer and card provenance persist the
  resulting instructions. Saving a preset grants no execution permissions.
- Execution Timeline joins Crew sessions and attributed Captain turns by
  execution ID. Task Progress presents one run at a time, with retired
  evidence identified separately from current scope. Neither changes status.
- A coalesced WebSocket invalidation follows SQLite commits. Reads are scoped
  to the active screen. Reconnect, focus and a periodic refresh cover missed
  events and rolling time boundaries. Workspace lists use their existing
  streams. Operational writes alone do not trigger Captain notifications.

## Consequences

The only new persisted state is the project preset. It is removed with the
project. Pipeline files remain authoritative and can be edited independently.
Missing stages require reselection. The model chart covers recorded input
and output, while cache writes are displayed separately. Historical detail
cannot be recovered after deletion of the underlying execution records.
