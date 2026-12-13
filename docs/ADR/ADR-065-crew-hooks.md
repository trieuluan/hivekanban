# ADR-065 Native QA evidence and project hook permissions

**Status** Accepted

**Date** 2026-12-13

## Context

ADR-064 verifies Git revisions after a Crew turn. Browser sessions can disappear before a status update, and each CLI exposes different opportunities to inspect commands. Plugin manifests can contain executable code.

## Decision

In **Hooks & Xác minh**, enable only the individual checks and permissions you need for a trusted project. All new options default to off. Existing settings remain readable.

### Native browser evidence

When CDP verification is enabled, run an authorized `preview_qa` plan during each Crew turn, including repairs. The QA endpoint attaches a pending record only when exactly one coding execution is running in that workspace. Both Electron and standalone QA use the same reporting path. The database stores the verdict and error counts by execution. Every plan must pass with complete results and zero console and network errors. Missing, interrupted or assisted runs block completion. Opening a tab, reading diagnostics manually or receiving HTTP 200 alone cannot satisfy this requirement.

### Command and edit hooks

The Claude Code SDK, Codex, ACP and OpenCode clients evaluate command rules on the requests they receive. Rules can deny force pushes, sensitive file arguments and absolute paths to primary checkouts. Claude Code SDK also checks paths before direct file operations. CLI-internal commands, headed sessions, aliases, relative paths and shell expansions may escape these checks. Use OS isolation when enforcement is essential.

Claude Code SDK can run rustfmt on Rust or Prettier on web files after Write, Edit and MultiEdit, and run ESLint on JS, TS and Vue. Only existing files inside an isolated Git worktree qualify. Each tool has a ten-second timeout and may execute project configuration with local privileges. Failures return bounded diagnostics to the agent. Enable a completion check separately to require a passing result.

### Plugin authors

Declare an array in `plugin.json` or `.claude-plugin/plugin.json`.

```json
{
  "name": "web-checks",
  "version": "1.0.0",
  "hivekanbanHooks": ["pre_force_push", "post_lint", "stop_web"]
}
```

Supported permissions are `pre_force_push`, `pre_sensitive`, `pre_checkout`, `post_format`, `post_lint`, `stop_rust`, `stop_web`, `stop_python` and `stop_browser`. Each maps to one built-in rule. Unknown permissions invalidate the declaration. ADR-045 continues to exclude arbitrary plugin shell hooks.

## Consequences

Installation grants no permissions. Each grant binds the project, plugin name, version, asset hash and rule. Review and remove stale grants after disabling, updating or uninstalling a plugin. The enabled project rejects stale grants until you resolve them. You can still turn verification off. Command and edit permissions alone do not require a completion report.
