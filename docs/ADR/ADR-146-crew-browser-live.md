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
the viewer. After 6.5 seconds without Crew activity, PiP keeps the bound tab
visible and captures every 2 seconds instead of every 250 ms. New activity
restores the faster cadence. Docked and fullscreen viewers stay at the faster
cadence. Frame reads do not refresh the activity timestamp. A running execution
and a connected chat are required to show the bar. The separate QA monitor
continues to own isolated QA tabs.

## Consequences

The viewer is read-only. It requires the desktop bridge and does not navigate
or focus the target. Chat filters the local error cache by workspace and visible
execution IDs. The cache retains up to 80 reports with 40 entries each. It
excludes frames and response bodies. Reports are local to the Electron profile
and may be evicted independently of the conversation.

## Desktop viewing modes (2026-12-24)

The active session shows a draggable PiP inside the app. Closing it suppresses
automatic display for the current execution. Only position and width persist
locally. Opening the feed selects a transient Browser Live tab in the right
workbench. Fullscreen covers the application window and Escape restores the
previous view. Only one viewer polls for frames, and polling pauses while the
document is hidden. An explicitly opened viewer can stay open during idle time.

The host keeps up to 40 recent action names and normalized cursor positions
in memory for the execution. It excludes typed strings and command arguments.
Console and network reports retain their separate lifecycle.
