# ADR-144 – Background Computer Use in HiveKanban Desktop

Status: Accepted
Date: 2026-12-23

## Context

Captain and Crew need a common way to inspect and operate a specific macOS window while the owner works elsewhere. The Phase 1 probes in `scripts/computer-use` showed that individual apps expose different Accessibility actions and that a successful dispatch can have no visible effect.

## Decision

On macOS 14 or later the classic Electron window exposes **Settings → Computer Use**. The owner grants one window to one role for 30 minutes across all boards. Observation is the default. Control enables presses, value replacement and vertical scrolling. Screen Recording and Accessibility are both required. Only share windows whose content may be sent to the configured model.

Electron holds the grants in memory. The Rust server connects to the desktop through a WebSocket authenticated with the existing Electron secret. Eligible new coding executions receive the `hivekanban-computer` HTTP MCP server through the shared executor registry while their role has a grant. Plan and offline stages are excluded. A bearer token identifies the execution, workspace and role. The tool cannot grant itself permission. Executions with a live token see the current grants for their role. Removing the last grant for a role invalidates those tokens.

Use `computer_use` to list grants, open a window, inspect a snapshot or screenshot, act on a fresh element reference and close. Each execution and window can hold at most one session. A session ends on close, a native failure, 120 seconds of inactivity, execution end or revocation. Disconnecting drops all grants. **HiveKanban → Stop Computer Use** revokes all grants immediately.

## Consequences

- The native helper uses ScreenCaptureKit and Accessibility. It rejects ambiguous, minimized and foreground windows. It never activates an app, synthesizes global input or uses the clipboard. An app may itself react to an action by changing focus. The guard stops further actions when it detects a change and cannot undo the action.
- Verify effects with a fresh snapshot. A timeout leaves the effect uncertain. Avoid automatic retries of writes.
- The bridge keeps frames in memory. Screenshots can contain sensitive information even when the accessibility snapshot excludes secure fields. Executor transcripts and provider retention policies still apply.
- This is a permission boundary for the built-in tool. Local shell access, other MCP servers and independent OS privileges remain separate. Existing executor eligibility for Captain is unchanged.

## Phase 3 – Owner picture-in-picture

The desktop opens a non-activating macOS panel when the first Computer Use session opens. Select a tab to watch a different window. Drag the header to reposition, collapse it to show only the role and activity, or hide it and reopen it from **HiveKanban → Show Computer Use PiP**. Ending a session keeps its grant available. Revoking it removes that permission as well.

The panel runs a local document with a dedicated sandboxed preload. It receives session metadata and a single validated window source. It never receives typed text, MCP tokens or microphone audio. The live image itself can show confidential material. The preview is visible on other desktops, so hide it before sharing your screen.

Electron streams the selected window directly. A separate native helper checks its identity, background state and OS permissions approximately once per second. The renderer stops capture if validation fails or no update arrives for 2.8 seconds. Switching sessions, collapsing, hiding or closing the panel stops the previous track. Watching does not extend the agent idle timeout. MCP screenshots still use ScreenCaptureKit on demand.

Repeated ScreenCaptureKit enumeration during streaming caused timeouts during macOS integration tests. Window discovery and identity checks now use Core Graphics window metadata. The actual image stays in the desktop panel and is independent of the agent command channel.
