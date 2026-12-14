# ADR 078 — Share the remediation report contract

Status — Accepted

Date — 2026-12-14

## Context

A Captain using a cached tool schema can omit the resolution when proposing a new permission after investigation stops. Requiring a second description of the same choice blocked review.

## Decision

Generate the MCP input schema and API report from the same Rust types. Keep the session ID in the MCP envelope. For a stopped external investigation with changed evidence and a distinct scope, the server can describe a pending permission from a validated brief containing one resume choice and a pause choice. Explicit resolutions still undergo validation. Detected service interruptions require verified restore information.

## Consequences

The proposal replaces the old decision and awaits owner review. It grants no execution. External proposals retain their preflight requirement even when reported as design decisions. Clients still supply the original session and current version. No stored findings are replayed.
