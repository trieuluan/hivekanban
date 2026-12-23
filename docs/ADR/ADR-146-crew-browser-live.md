# ADR-146 — Live Chromium preview and error reports in Crew chat

Status: Accepted
Date: 2026-12-23

## Context

Opening a URL in another tab loses the state of a running preview. A Crew
execution may use a hidden Chromium window while the owner works elsewhere.
The window can outlive the turn, so its existence cannot indicate agent activity.

## Decision

The backend associates browser commands with the unique running coding agent
execution in the workspace. If the association is ambiguous, it omits the ID.
All executors share this bridge.

The Electron viewer reads frames on demand from the bound WebContents. A
token pins the viewer to one tab and execution. Changing the binding invalidates
the viewer. Activity expires after 6.5 seconds of inactivity. A running execution
and a connected chat are required to show the bar. The separate QA monitor
continues to own isolated QA tabs.

## Consequences

The viewer is read-only. It requires the desktop bridge and does not navigate
or focus the target. Chat filters the local error cache by workspace and visible
execution IDs. The cache retains up to 80 reports with 40 entries each. It
excludes frames and response bodies. Reports are local to the Electron profile
and may be evicted independently of the conversation.
