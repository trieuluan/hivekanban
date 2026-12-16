# ADR-106 Task progress and Preview continuity

Status — Accepted

Date — 2026-12-16

## Context

A successful process can leave part of a task unfinished. A later summary can
omit requirements. Desktop guests can disappear during route changes and an
iframe can mount while another browser is already processing commands.

## Decision

The assignment snapshot stores the card title and description for each linked
Crew execution. Title and description edits retire earlier claims, including
when the old text is restored. Captain notes remain advisory. The card is a
working baseline, and explicit Owner corrections take precedence.

The workspace-bound Crew MCP server exposes report_progress. It accepts a
batch of named criteria with evidence or next steps for the current running
execution. Only the latest update for each criterion within the revision is
used. New criteria can be discovered during work. Pending items survive an
incomplete handoff. Reconcile uncertain effects before repeating an action.

Review delivery and follow-ups include bounded progress data. Missing tool
support or missing reports leave the existing summary and artifact workflow
available. Captain assesses actual coverage and delegates remaining steps.
No checkpoint changes the board, schedules an executor, authorizes actions
or supersedes the existing review, approval and budget mechanisms.

Preview capabilities are discoverable without launching Chromium. Normal
workspace RPCs use one browser route until explicit open. Isolated QA never
uses the interactive iframe to capture screenshots. A partial turn with
reported pending work keeps its managed document mounted for up to three
minutes during review. Turn end still clears mocks and isolated QA.

Electron retains recent detached diagnostics for up to two minutes. A fresh
snapshot can rebind the same logical tab at the same URL and restore its
viewport. If the guest is gone, a snapshot can reopen a previously requested
HTTP(S) root in a project-partitioned background window. This excludes
credentials, query strings, fragments and known login redirects. Other URLs
require explicit selection or open by the agent. Never replay input.

## Consequences

The renderer still owns manual webviews. Closing a view can lose unsaved DOM
state or tab-local login data. No browser recovery can recreate that state.
An execution exit or a list of verified claims alone cannot prove completion.
Existing projects need no task templates. Migration 20261216000011 adds local
tables and a scope invalidation trigger without replaying historical work.
