# ADR 172 — Keep test resources scoped to their execution across sleep

Status — Accepted

Date — 2026-12-31

## Context

A UI audit on HIVE-108 stopped before its driver called close. Chrome and its helpers kept the workspace open after the card finished. A laptop can also stop sending output while asleep, even though the driver and its browser are healthy.

## Decision

On Unix, share the execution socket from ADR-127 with temporary tools launched by headless crew runs. A separate Node process owns the browser and a fresh profile. It closes the browser when the driver disconnects, the execution socket closes, or the driver asks it to stop. A driver launched outside a crew run uses the parent channel alone.

Isolated dev commands use the existing supervisor and its dedicated process group. The wrapper consumes the lease variables before starting the command. Detached terminals and separately managed preview servers retain their own lifetimes.

A sleep or scheduling gap pauses inactivity decisions. Watchdogs discount elapsed pause time and allow 120 seconds for recovery. Explicit cancellation and confirmed process exit remain effective. The renderer checks connectivity using a read-only request. It never submits the previous turn again.

## Consequences

Closing the backend releases its headless leases even after a crash. No PID list needs replay on startup. Workspace checks from ADR-124 still retain unverified holders, including legacy Chrome instances and programs that escape supervision. Killing the supervisor itself can leave a holder. Resources exposes the PIDs for inspection. An upstream request can expire while asleep.
