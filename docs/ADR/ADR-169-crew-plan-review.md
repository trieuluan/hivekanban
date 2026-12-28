# ADR 169 — Persist Crew planning when a turn starts

Status — Accepted

Date — 2026-12-28

## Context

Captain can switch an existing Crew session into Plan mode. A native approval waiter ends with the process. An artifact alone cannot prove which revision the owner reviewed.

## Decision

Apply the planning policy even when a card specifies DEFAULT. An explicit planning choice takes priority for new work. Bind the resolved Plan turn, its repository bases and the open card in the same SQLite transaction. Exclude unlinked workspaces, Captain and plan discussions. Keep the existing review, checkout validation, Captain review and owner decision paths.

Only the current planning execution can publish a fresh plan. A completed publication survives process shutdown. Present one dialog per pending version in the active UI and keep manual access on the board. Rebuild the prompt from stored review state on reload. An interrupted turn without a published snapshot requires inspection. Never infer approval from a file or replay a tool call.

## Consequences

An existing approved plan requires an explicit replan before a new planning turn. Concurrent planning attempts on a card fail before a second agent starts. A historical plan with no workflow requires separate verification of its original submission and checkout.
