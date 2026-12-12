# ADR-059 — Native Preview controls and QA handoff

**Status** Accepted

**Date** 2026-12-13

**Related** [ADR-057](ADR-057-isolated-preview-qa.md), [ADR-058](ADR-058-preview-regression.md)

## Context

Crew needs to exercise nested controls, inspect failures and let the owner
intervene in a running test. Repeating an input after losing a reply can
submit a form twice. An assisted case can also produce a misleading baseline.

## Decision

Keep the existing Electron and standalone Chromium CDP adapters. Use typed
operations through the workspace Preview MCP server. The web iframe fallback
stays unchanged.

### Native page zoom on desktop

Use `preview_open` on a desktop page, `preview_zoom` with `percent=200`,
then `preview_zoom_status` to read the current zoom. Use 100 to reset.
Electron changes the page zoom factor. Chromium independently reports
the visual viewport zoom, pinch scale and CSS layout dimensions.
The separate `preview_resize` option `zoom_percent` simulates layout reflow.
Reset that emulation before testing native page zoom.

For isolated QA, add `"native_zoom_percent": 200` to a desktop case in
`preview_qa`. At a fixed 1440 × 900 viewport, expect approximately 720 × 450
CSS pixels. The JSON and HTML reports retain before, after and final readings.
The Workbench fit scale is independent of browser zoom. This requires the
Electron host even in headless mode. Chrome Settings UI is outside this test.

### Target a control

Use CSS, snapshot references, or exact locators such as `role=button|Save`,
`text=Save` and `label=Choice`. Separate scopes with ` >>> ` to enter
same-origin frames and open shadow roots. The probe checks stability and
hit testing before dispatch. Refresh a stale snapshot reference. Role and
label matching cover common HTML controls and explicit ARIA attributes.

For example, pass this request to `preview_control`.

```json
{
  "operation": {
    "kind": "set_checked",
    "target": "#fixture >>> my-form >>> label=Choice",
    "checked": true
  }
}
```

- Use `select`, `set_checked` and `dialog` in interactive Preview or QA plans.
  Arm one dialog response immediately before the trigger. It expires after
  ten seconds. Electron simulates page dialog functions and reports
  `simulated`. Standalone Chromium handles the CDP dialog event. Check the
  resulting state explicitly.
- Use `tabs`, `new_tab`, `switch_tab` and `close_tab` with a mounted desktop
  Workbench. Only extra agent-created tabs can be closed through this API.
- On loopback, upload synthetic text up to 256 KiB or download up to 1 MiB
  from a same-origin link into artifacts. Storage lists visible names.
  Use non-sensitive `qa_` keys for test values. Cookies report presence.
- Use `metrics` for cumulative task time and heap counters. Use
  `accessibility` for a bounded role and name snapshot. For local socket
  details, pass the socket ID as `request_id` to `preview_requests`. The
  buffer holds up to 20 JSON frames of up to 4 KiB each. Field redaction
  cannot identify arbitrary secrets. Use synthetic data.

### Hand off a desktop QA case

Pause or take control at the next step boundary. Return control to continue
in the same target. Pauses share a 60-second allowance per case. If the owner
intervenes, a passing case becomes BLOCKED and cannot establish a baseline.
An interrupted bridge can retry the handoff check. Inputs are never replayed
automatically. Electron closes a QA target if debugger detachment breaks
active fixture interception. Keep backend services isolated independently.

## Consequences

Recorded runs can include a JPEG after each action except dialog arming.
The HTML timeline displays durations, simulated responses and missing frames.
These artifacts may contain page content. Keep recordings local and use
only approved synthetic inputs. The adapters require no Playwright runtime.
