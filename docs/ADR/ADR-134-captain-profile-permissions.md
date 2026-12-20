# ADR-134 — Captain permissions follow the selected agent profile

**Status** Accepted
**Date** 2026-12-20

## Context

Captain launches applied extra permission flags and intercepted approval requests. This changed the behavior of profiles configured in Settings → Agent.

## Decision

Use the selected profile and the CLI's native modes on launch and resume. Keep the Captain prompt, project directories, extension scopes, on-demand selection and skill delivery. Keep managed stages and command guards independent.

For Claude, Codex and Antigravity, grant individual coordination tools on the local HiveKanban Captain endpoint. Plan receives the board read list. Other executors continue to use their native MCP approval mechanisms. The server enforces board scope and owner decisions.

## Consequences

Profiles can permit edits and commands in linked repositories. Choose a restricted profile when needed. External tools can prompt or fail in headless mode if the selected profile requires confirmation. AGY supports native Plan and Auto in headless runs.
