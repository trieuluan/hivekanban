# ADR-131 — Read-only MCP gateway for Plan-First

**Status** Superseded by [ADR-133](ADR-133-native-plan.md)

## Context

ADR-130 established a pinned CodeMap runtime. Other MCP servers may advertise mixed permissions or change a tool after discovery. A read-only agent can still delegate writes to a separate process.

## Decision

Keep CodeMap's pinned runtime. For additional servers, apply the existing board, role, enablement and on-demand filters first. The backend checks the live tool list for each selected server under a bounded deadline. It supplies Codex, Claude Code and Antigravity with server-specific grants. The CLI connects to HiveDeck's stdio gateway under the existing lifetime supervisor. The gateway reconstructs calls and only returns text results.

The gateway requires explicit read-only and non-destructive annotations. Local tools must also declare closed-world behavior. Ask and Block policies exclude tools. Allow never overrides these checks. Duplicate names, unsupported pagination, missing evidence, or a changed tool definition fail closed. Before forwarding each call the gateway fetches the live list and compares the tool definition with the digest established for this turn. Native agent reads remain available if verification fails.

- On macOS, support Node scripts specified as an absolute JS entry point outside the worktree, and a single unambiguous cached scoped package selected with `npx -y @scope/package` or its `@latest` form. Never install dependencies during discovery. Run Node with cleared environment and restricted file reads inside a deny-by-default macOS sandbox. The code may read the selected worktree, package directory and system runtime files. File writes, child processes and network connections are blocked. Hosts without this isolation skip these servers.
- Remote access is limited to the public [Context7](https://mcp.context7.com/mcp) and [OpenAI Docs](https://developers.openai.com/mcp) HTTPS endpoints and their known documentation queries. Require the expected server identity, reject redirects and omit credentials. Queries leave the machine. This relies on the provider to perform the advertised read. Add providers only after reviewing their endpoints and tools. OAuth, custom headers and unknown endpoints stay unavailable.
- The gateway trusts the installed host and Node binary. It cannot validate the truth of returned content. Treat tool output as untrusted data. The policy applies to managed Plan turns. Auto and independent CLI sessions keep their existing configuration.

## Verification

Build the backend and run the following on a macOS development host with the ADR-130 runtime installed. The live tests use synthetic public queries and a temporary worktree.

```sh
cargo build -p server --bin server
HD_PLAN_TEST_BINARY="$PWD/target/debug/server" cargo test -p executors --lib plan_mcp -- --include-ignored
```
