# ADR-056 — Native input and temporary network fixtures in Workbench

**Status** Accepted
**Date** 2026-12-13
**Related** [ADR-037](ADR-037-headless-browser-ui-testing.md)

## Context

A native dialog in BOTT-122 stayed open after Electron returned success for Escape.
The desktop host omitted the virtual key code that standalone Chromium supplied.
A viewport resize also left touch input disabled. The QA project lacked a way to
exercise screens against synthetic JSON without writing seed data.

## Decision

The workspace preview MCP exposes 20 tools. The backend converts keyboard and
gesture requests into bounded CDP input sequences for both engines. The browser
RPC accepts typed actions only. Snapshot references retain the node in the
current document and resolve its position and hit target again at action time.
A shared DOM probe supplies inspection, waits and assertions. The iframe bridge
returns an explicit unsupported error for native QA actions.

### Verify a mobile dialog

1. Open the synthetic app at 320 × 568 with mobile emulation enabled.
2. Use `preview_snapshot` and `preview_click` to open the dialog.
3. Call `preview_wait_for` with target `dialog[open]` and condition `visible`.
4. Call `preview_press_key` with key `Escape`.
5. Wait for `dialog[open]` to become `hidden`. Use `preview_assert` to check that the opener is `focused`.

Use viewport CSS pixels for `preview_gesture`. Touch needs mobile emulation.
For desktop reflow tests, `preview_resize` with width 1440, height 900 and
`zoom_percent` 200 emulates a 720 × 450 CSS viewport with twice the pixel
ratio. It leaves the owner's browser zoom setting unchanged.

### Run against synthetic responses

Only use a dedicated loopback QA app disconnected from live services. Open
`about:blank`, then call `preview_mock_routes` with a payload such as

```json
{
  "origin": "http://127.0.0.1:5180",
  "start_path": "/chart",
  "routes": { "/api/trace": { "items": [] } }
}
```

This installs interception before navigation. Existing tabs can omit
`start_path` and set `reload` to true if their origin matches. Each call replaces
the fixture set. GET paths match exactly, ignoring the query. Responses are
HTTP 200 JSON. The tab blocks unmatched API paths, unmatched fetch/XHR,
non-GET requests and cross-origin HTTP while mocks are active. Static assets
still come from the QA app. WebSockets and other processes are outside the
interceptor. Existing profile storage is shared according to project settings.

Use `preview_requests` to check the mocked flag. Request details only return
same-origin loopback JSON up to 64 KiB with common sensitive keys redacted.
WebSocket records contain frame metadata. Report mock evidence separately from
backend verification. Use `preview_reset_routes` when finished. Opening a new
URL via MCP, takeover, Crew completion and a five-minute timeout also remove
overrides. Once reset, subsequent requests can reach the app again.

## Consequences

The desktop and standalone transports each own their network event listener.
Both need a smoke test when changing interception. Run `node tests/preview-smoke.cjs`
in `packages/desktop-electron` and `cargo test -p services --lib preview_chrome_smoke -- --ignored`
from the repository root with Chrome installed.
