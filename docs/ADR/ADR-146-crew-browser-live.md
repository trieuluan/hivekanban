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

The desktop viewer binds to a single tab and execution using an opaque key.
Changing the binding invalidates the viewer. The Crew tab uses the native
surface from ADR-061 inside a hidden Electron BaseWindow. Its project partition
and navigation policy stay separate from the isolated QA session. Showing
the tab moves the same WebContentsView into the main window. A second
transparent view intercepts input and draws Crew actions. Clicking the PiP
opens the dock without delivering the click to the page.

Keep the CSS viewport and device scale independent of the viewing rectangle.
Reapply mobile touch emulation after moving between windows. Park the surface
on dismissal, navigation, takeover or a hidden document. The viewer never
moves a user's existing Workbench webview. Use JPEG frames for those tabs,
custom viewer zoom and when a native surface would obscure a menu or dialog.

The viewer reads metadata every 250 ms. After 6.5 seconds without Crew
activity, PiP checks every 2 seconds. These intervals also control fallback
polling. Docked and fullscreen viewers retain the faster cadence.
Reads do not refresh the activity timestamp. A running execution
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
previous view. Only one viewer requests a surface or frames. It releases the surface
while the document is hidden. An explicitly opened viewer can stay open during idle time.

The host keeps up to 40 recent action names and normalized cursor positions
in memory for the execution. It excludes typed strings and command arguments.
Console and network reports retain their separate lifecycle.

## Isolated Crew viewer on macOS (2026-12-29)

On macOS, Chromium temporarily enlarges its native render widget to the
emulated viewport during CDP screenshot capture. This also happens when
a resize primes the compositor. The widget can cover adjacent chat panels
even while the Electron view reports the correct bounds.

Keep the Crew surface in its hidden window for PiP, Workbench and fullscreen
on macOS. Subscribe to compositor frames at a target of 30 FPS. The React
viewer requests the next JPEG after the previous IPC returns. Keep only the
latest unencoded frame and release subscriptions on dismissal, takeover or
renderer inactivity. Use capturePage when subscription fails or no frame
arrives within 250 ms. Limit preview resolution to twice
the requested width. Agent screenshots, touch input and layout retain the
original viewport. Other platforms retain the native surface path.
