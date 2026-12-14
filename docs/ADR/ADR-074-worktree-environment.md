# ADR-074 Worktree environment discovery and review

**Status** Accepted
**Date** 2026-12-14

## Context

Git worktrees usually omit ignored setup files. A Crew session could mistake an empty checkout for a missing project configuration. After a one-time approval, Captain could send this same obstacle back for another Owner decision.

## Decision

Session status and corrective Crew prompts share a fresh comparison of registered repositories and their linked worktrees. Inspect only known setup markers using filesystem metadata. Skip direct folders, missing checkouts and linked markers. Never load values, copy credentials, execute setup commands or contact a runtime during discovery.

Captain resolves routine setup within the existing approval. A marker is a lead. It cannot prove which code is running, identify an account or authorize access. Keep actual Owner constraints and verify target identity and isolation before any side effect.

Review a completed resume grant against its session and version. An unresolved dependency follows ADR-073's bounded read-only review schedule. A new Owner request needs an explicit scope expansion, changed evidence and a concrete alternative. A repeated approval cannot authorize another run.

## Consequences

No extra permission or runtime dependency is introduced. The comparison covers common conventions and at most twelve linked repositories. Captain still judges semantic differences in free text. The ledger can detect normalized duplicates and enforce review state, but cannot prove that two differently phrased scopes mean the same thing.
