# Lifetime of injected MCP processes

Status — Accepted
Date — 2026-12-20

## Context

An executor can finish while a package runner and its MCP server still hold the working directory. The process can also outlive a tools discovery probe. As required by ADR-124, an orphaned PID and a matching command name cannot establish ownership.

## Decision

On Unix, HiveDeck wraps each injected stdio command before serialising the executor configuration. The server binary has a lightweight supervisor entry point which inherits the protocol streams and starts the command in a new process group. The supervisor holds the unreaped child handle until termination. It never accepts a PID from a client.

Each headless execution owns a separate Unix socket. Ending the execution, cancelling startup or losing the backend connection closes the channel. Detached tmux clients can survive a backend restart, so their supervisors watch the direct parent instead. Discovery probes have their own process group and drop guard. HTTP servers and MCP entries outside HiveDeck injection remain outside this lifecycle.

## Consequences

The cleanup dialogue shows an estimate only for eligible worktrees. Inspect the process names and PIDs to diagnose a retained folder. A label such as CodeMap is for display only. Close unverified applications separately and check again. An execution predating supervision, a process that escapes its group or a supervisor forcibly killed before cleanup may leave an unverified holder. The deletion checks remain authoritative.
