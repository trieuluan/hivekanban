# ADR-130 — Read-only Plan-First and verified MCP tools

**Status** Superseded by [ADR-133](ADR-133-native-plan.md)
**Date** 2026-12-20

## Context

A planning prompt and MCP annotations cannot enforce read-only access. A server can act during initialization, before the client sees its tool list. A tool can also change behavior while keeping its name.

## Decision

HiveDeck checks executor support before launching a planning turn. Codex uses the read-only sandbox. Claude Code and Claude Code Headed use the headless permission path with restricted tools. Antigravity uses sandboxed Plan in a separate launch directory and rejects active global MCP servers. Other executors reject Plan until their integration can enforce it. The host saves the returned artifacts.

For each turn, respect plugin selection and scope. For CodeMap, launch a known local entry with a pinned SHA-256, a clean environment, and Node filesystem permissions. Never execute plugin commands to discover whether they are safe. Check the live tool manifest against the expected local reads, excluding tools set to Ask or Block. An absent runtime or a failed check leaves native reads available. ADR-131 extends this policy to additional MCP servers. A user does not need to approve each tool.

## Installation and verification

Use a trusted Node 24 installation and trusted package dependencies. From the CodeMap checkout build the MCP package with `pnpm run build:mcp` and run `pnpm --filter @codemap-ai/mcp pack --pack-destination /tmp`. In the HiveDeck checkout set `PACKAGE` to the absolute path of that local tarball. Use an empty dedicated runtime directory for a new install.

```sh
RUNTIME="$PWD/dev_assets/runtime/codemap-plan"
mkdir -p "$RUNTIME"
npm install --prefix "$RUNTIME" --ignore-scripts --no-save --no-audit --no-fund "$PACKAGE"
shasum -a 256 "$RUNTIME/node_modules/@codemap-ai/mcp/dist/index.js"
cargo test -p executors --lib plan_local_runtime -- --ignored
```

Packaged installations use the corresponding asset directory. Compare the digest with `ENTRY_SHA256` in `crates/executors/src/plan_mcp.rs`. Review changes and rerun the tests before updating the pin. Restart the backend to load new Rust code.

## Consequences

The runtime is separate from Auto and currently requires Unix. Each planning process builds its own in-memory index. Trust still depends on the local CLI, Node executable, dependencies, and installation directory. The digest covers the entry bundle only. This policy governs HiveDeck-managed turns. It does not constrain independent terminals or guarantee isolation from a compromised host.
