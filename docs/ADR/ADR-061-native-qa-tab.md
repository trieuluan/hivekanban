# ADR-061 — Native QA tab in the desktop Workbench

Status: Accepted
Date: 2026-12-13

## Context

ADR-057 isolates QA from the user's browser state. The floating monitor shows sampled frames and cannot offer direct interaction within the workspace.

## Decision

An Electron QA session owns one sandboxed WebContentsView. Move that view between its hidden window and the active Workbench tab. The main renderer supplies bounds and receives a limited view of the session via IPC. A second transparent view draws Crew actions and shields pointer input until takeover. Hide the native surface when a menu or modal would be covered. Scale CDP input with the display while keeping the original CSS viewport for regression captures.

The runner sends step kinds and timings without typed values or selectors. Read the DOM summary only while its pane is selected. Keep at most four recent workspace results in memory, each with an optional JPEG. Existing handoff, assisted-run and timeout rules apply. Restore the test viewport on handback.

## Consequences

Closing or minimizing the tab leaves the case running. Explicit headless sessions stay hidden. The board retains its monitor for visible cases. External Chrome processes and the web client are outside this integration.
