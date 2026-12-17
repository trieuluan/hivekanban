# ADR-114 Executor versions

Accepted on 2026-12-17.

## Context

The coding executor, terminal, login helper and suggestion worker could launch
different versions. Updating a CLI during an ongoing conversation can break
resume or change its output protocol. ADR-026 already uses side-by-side
installs for router updates.

## Decision

Use the registry in `executors::versions` for npm-backed CLI commands. Keep
explicit command overrides and the headed Claude local preference. OpenCode,
Cursor, Droid, MiMo and Antigravity are externally managed. Read their local
versions on demand and leave their installations alone.

Auto Stable follows the npm latest tag after validation, excluding prereleases
except AMP's timestamp and git hash release scheme. Latest accepts prerelease
tags but still runs the same checks. Pinned takes an exact semver. Local
selects PATH. Installation uses a fresh prefix, a temporary home and no global
writes. A failed probe leaves the active pointer intact. Probe CLI options
and check ACP or the bundled Codex protocol and model catalog where applicable.
Do not send prompts during checks.

A per-package filesystem lock serializes updates. Publish the version directory
before replacing state.json atomically. Keep old installs to serve session
bindings under runtime/executors. Store a binding on first use and keep it on
resume. A legacy resume with no binding uses the registry baseline. Do not
terminate, replay or retry a running task. Rollback switches new sessions to
the previous release and disables automatic upgrades until explicitly restored.

## Consequences

A machine can retain multiple versions. External binaries can change outside
HiveDeck. CLI checks cannot guarantee all models, MCP extensions, credentials
or future streaming events work. New protocol features may still require
adapter changes. No database migration is required.
