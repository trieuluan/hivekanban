# ADR 170 — Isolate backend ports across worktrees

Status — Accepted

Date — 2026-12-30

## Context

Two development servers can share a temporary directory. When the second
server published its port, the first started sending new agent requests to
the second server. The receiving LLM proxy returned HTTP 404 because it
had no route for that execution. Captain and Crew tools could also reach
the wrong board.

## Decision

Share one ClientInfo per deployment with every container clone. Use the
bound listener port for the LLM proxy, MCP endpoints and headed approval
hooks. Register both listener addresses before starting the recurrent
scheduler and orchestrator compactor. This also covers dynamic ports and
the embedded server.

Keep file discovery for external clients. The primary checkout retains
the existing file format and location. A linked HiveDeck checkout uses
a private directory under the temporary directory, keyed by checkout
path. The server holds an exclusive lock for the lifetime of its
publication. A second server in the same directory can still run on a
different port without overwriting the first publication.

## Consequences

Start the TUI, Telegram bridge or standalone MCP client in the same
checkout and temporary directory as the intended backend. You can set
an explicit backend URL when running elsewhere. Keep separate asset
directories for concurrent servers. Port isolation does not isolate
databases or home directories.

Run `python3 scripts/probe-isolated-mcp.py --shared-tmp` to exercise two
servers, independent discovery, MCP calls and restarts.
