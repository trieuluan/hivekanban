# ADR-104 Inline chat suggestions

Status — Accepted

Date — 2026-12-16

## Context

Captain and Crew share a Lexical composer. Completions should stay out of drafts,
clipboard text and outgoing messages until explicitly accepted. Unsent text
requires a separate choice before it can go to a model.

## Decision

Both options default to off. With suggestions enabled, the editor matches
recent user messages in the current session after a short pause. It displays
a suffix through CSS on the last text node. Tab inserts the suffix, Right
inserts one word and Escape dismisses it. Existing send shortcuts still apply.
Only plain, single-line drafts at the end of a paragraph qualify. Composition
and typeahead take priority.

An independent opt-in allows a local miss to call the configured HiveRouter
Fast model. The request can include the draft, workspace label, role and
short excerpts of recent messages. The server checks both options and the
Fast mapping. It bounds time, response size and concurrent requests, without
creating a chat execution. Session-local caching and cancellation reduce
repeated calls.

## Consequences

Local matches depend on session history. Model suggestions can incur provider
charges and expose draft content to that provider. Input filters are best
effort. Cancellation prevents stale suggestions from appearing but cannot
recall a request already delivered to a provider.
