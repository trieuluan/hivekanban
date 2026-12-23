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
