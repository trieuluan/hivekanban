# ADR-110 Cross-card image references

Status — Accepted

Date — 2026-12-16

## Context

A Crew implementing a design may open a PNG from another workspace. A successful
CLI file read can coincide with a missing chat thumbnail. Neither event proves
that the model compared an approved design with the resulting UI.

## Decision

- Preserve the viewer workspace and the original issue, workspace and relative
  path. Chat and Workbench use one URL resolver. The scoped image handler and
  native attachment preparation check the same SQLite relationship. A project
  Captain uses its assigned project. Legacy unscoped paths remain local.
- Resolve the full path under the artifact root. Reject parent segments and
  symlinks, including symlinked issue and workspace directories. A missing
  workspace link never falls back to another card with the same filename.
- Extend ADR-063 to explicit local Markdown images using the URL emitted by
  list_artifacts. Keep the source beside the numbered input. Preserve text
  on lookup or decoding failure. Never fetch an arbitrary URL. The original
  local path remains available to file-reading CLIs in the dispatch.
- Codex ImageView confirms a file read. Track native input transport and
  thumbnail errors separately. Captain checks visual-comparison.md against
  both artifact lists. Record screen, state, viewport, reference, capture,
  differences and verdict. Identify rendered references and missing cases.

## Consequences

Visual assessment remains agent work. An existing session may need a new
dispatch to receive the guidance. The scoped resolver prevents accidental
cross-project resolution in these flows. It does not sandbox a CLI or replace
authorization for the existing local artifact browser.
