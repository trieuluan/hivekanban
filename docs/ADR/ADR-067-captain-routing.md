# ADR-067 Captain routing preferences

**Status** Accepted
**Date** 2026-12-13

## Context

A card can move between several Crew sessions. Different phases may benefit from different executors, while small changes can stay on one CLI.

## Decision

Store host preferences in captain-policy.json in the local asset directory. The settings API validates the registered executor IDs, percentage and switch limit. The API supplies defaults to the editor. Captain receives the policy on startup and through the existing instruction update path. Captain decides which phases are useful and identifies quota exhaustion from execution evidence. Routing preferences do not prove that an executor is installed or has credentials.

Captain reads context_policy for permitted phase targets, previews the handoff and stages a new session. The MCP path checks the source, pending plan approval and remaining budget. The database transaction counts existing handoffs across sessions and workspaces linked to the same card, falling back to the workspace for unlinked sessions. Manual owner handoffs remain available and count toward future automatic routing. A pending handoff should be reused.

## Consequences

Owner approval rules and verification still apply. For design work Captain should request Plan First and wait for approval. A card without a recorded plan relies on Captain following that instruction. Enabling quota switching does not poll external providers. The percentage setting applies to measured automatic session compaction independently of adaptive routing. The legacy tmux compactor retains its own token and age settings.
