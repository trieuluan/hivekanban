# ADR-144 – Background Computer Use in HiveKanban Desktop

Status: Accepted
Date: 2026-12-23

## Context

Captain and Crew need a common way to inspect and operate a specific macOS window while the owner works elsewhere. The Phase 1 probes in `scripts/computer-use` showed that individual apps expose different Accessibility actions and that a successful dispatch can have no visible effect.

## Decision

On macOS 14 or later the classic Electron window exposes **Settings → Computer Use**. The owner can deny a request in the originating chat, approve a window for that execution, or remember a signed application for a role across all boards. Persistent rules bind the verified signing team and bundle identifier to the access level. Control requires separate approval when only observation is trusted. A request without a verified signature can only be approved once. Both Accessibility and Screen Recording are required.

The desktop connects to the Rust server through the authenticated WebSocket. Eligible coding executions receive the HTTP MCP tool before any grant. Planning and offline stages remain excluded. The server binds the execution, workspace and role to a bearer token. The tool may request a named app, but only the owner UI can approve it. Unanswered prompts time out after 105 seconds. Access has no 30-minute deadline. A remembered rule creates an execution-specific grant on a matching request. Electron stores only the rules in the local profile. Disconnect cancels prompts and clears live grants. Revocation removes the rule and its active grants.

Use `computer_use` to list grants, open a window, inspect a snapshot or screenshot, act on a fresh element reference and close. Each execution and window can hold at most one session. A session ends on close, a native failure, 120 seconds of inactivity, execution end or revocation. Disconnecting drops all grants. **HiveKanban → Stop Computer Use** revokes all grants immediately.

## Consequences

- The native helper uses ScreenCaptureKit and Accessibility. It rejects ambiguous, minimized and foreground windows. It never activates an app, synthesizes global input or uses the clipboard. An app may itself react to an action by changing focus. The guard stops further actions when it detects a change and cannot undo the action.
- Verify effects with a fresh snapshot. A timeout leaves the effect uncertain. Avoid automatic retries of writes.
- The bridge keeps frames in memory. Screenshots can contain sensitive information even when the accessibility snapshot excludes secure fields. Executor transcripts and provider retention policies still apply.
- This is a permission boundary for the built-in tool. Local shell access, other MCP servers and independent OS privileges remain separate. Existing executor eligibility for Captain is unchanged.

## Phase 3 – Owner picture-in-picture

The desktop opens a non-activating macOS panel when the first Computer Use session opens. Select a tab to watch a different window. Drag the header to reposition, collapse it to show only the role and activity, or hide it and reopen it from **HiveKanban → Show Computer Use PiP**. Ending a session keeps its grant available. Revoking it removes that permission as well.

The panel runs a local document with a dedicated sandboxed preload. It receives session metadata and a single validated window source. It never receives typed text, MCP tokens or microphone audio. The live image itself can show confidential material. The preview is visible on other desktops, so hide it before sharing your screen.

A separate helper instance validates the selected window and captures a preview up to 640 pixels across every 250 ms plus capture time. It caches the ScreenCaptureKit window for that session to avoid repeated enumeration. The panel clears the image on validation failure or after 2.8 seconds without a frame. Switching sessions, collapsing, hiding or closing the panel stops the previous preview. Watching does not extend the agent idle timeout. MCP screenshots still use a separate channel on demand.

## macOS permission guide

Both dev and packaged apps use HiveKanban Computer Use.app (dev.hivekanban.computer-use) for Accessibility, Screen Recording and PiP. A small launcher uses LaunchServices to start a non-activating instance so macOS evaluates the helper independently of the terminal or desktop shell. The launcher bridges private pipes over a one-use Unix socket, checks the launched PID and unlinks the socket after connection. The helper checks the peer executable path and rejects standalone launches. The app lives next to the launcher in dist or Contents/Resources/bin outside ASAR. Dev builds default to ad hoc signing. Set HIVEKANBAN_HELPER_SIGN_ID to use a local signing identity. Changes to the signature can require renewed consent.

The floating guide resolves the helper from the main process launcher path for native dragging and Finder. The renderer supplies no file paths. Status polling never prompts or enumerates windows. The owner can explicitly request just the selected permission if the system pane rejects a drop. Only macOS grants access. Per-execution approvals remain separate.
