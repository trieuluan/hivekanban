# ADR-122 Optional Plan-First on Captain dispatch

Status — Accepted on codex/auto-dispatch

## Context

ADR-118 restricted Captain workspace creation to planning cards. An ordinary
open issue could pass the executor permission check and still receive HTTP
403 before the workspace handler ran. Retrying could never succeed.

## Decision

Let Captain start an ordinary open card directly. Omit `plan_first` to
inherit the card workflow. Keep project and repository validation, linked
workspace reuse, read-only Captain restrictions and owner review gates.
Return a tool error explaining invalid workflow arguments.

For Auto sessions, Claude Code and Codex handle permission callbacks using
the resolved mode. This supersedes the automatic tool list restriction of
ADR-118 for those callbacks. Auto covers external MCP tools too. Only enable
trusted servers in these sessions. A Codex permission grant lasts one turn.
User questions, authentication and plan decisions still require input.

## Consequences

The approval service can stay connected for real user input during Auto
sessions. Existing planning cards retain their review workflow. No issue
migration or automatic retry is required.
