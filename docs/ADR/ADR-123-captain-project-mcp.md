# ADR-123 Captain MCP coordination within a project

Status — Accepted on codex/captain-mcp

## Context

The Orbit gateway returned an empty HTTP 403 when a Captain moved a card to
any column except In Progress. The caller treated the failure as a transport
problem and retried. The gateway also hid delegation fields and restricted
artifact reads to three filenames. Some secondary identifiers and inventory
requests could still refer to other projects.

## Decision

Keep the active orchestrator and its project as the authority. Headed Claude
uses the same workspace endpoint as headless Claude. Check the project of
cards, parent and related cards, repositories, tags, memory, workspaces,
sessions, executions and wakeups. Check source links on split tasks. Filter
inventory before pagination. A workspace without a Captain binding or linked
card has no verified project, even when its repository is known.

Use the shared board status resolver and update handler. They own valid
column IDs, legacy names and sub-issue rules. The project gateway accepts
handoff details, explicit independent work and ordinary workspace options.
The artifact API checks paths within the selected issue.

Return tool failures with the JSON-RPC request ID and a reason. Keep Plan
read-only. Allow responses to pending Crew questions and tool permissions
only for the matching execution. Keep plan decisions and revision
confirmation with the owner. Preserve automatic workspace reuse by default.

## Verification

Run the server MCP route tests with temporary SQLite boards and a loopback
HTTP server. They exercise status writes and project isolation without
starting agents or running terminal-card worktree cleanup. The MCP router
test compares Captain tools with the global tools and the Plan read list.
