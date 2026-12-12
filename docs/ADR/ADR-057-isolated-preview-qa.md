# ADR-057 — Disposable browser tabs for Crew QA

**Status** Accepted
**Date** 2026-12-13
**Related** [ADR-056](ADR-056-workbench-browser-qa.md)

## Context

Interactive Preview uses the owner's project profile. Repeatable QA needs a
clean initial state, a bound on browser work and evidence that Crew can read
without importing every DOM snapshot into the conversation.

## Decision

Crew supplies a typed plan to the `preview_qa` MCP tool. A server worker runs
the plan through the existing CDP adapters. Electron creates a hidden window
with a fresh in-memory partition. Standalone Chrome creates a separate browser
context. The worker checks the page origin before each step and before collecting
evidence. It never selects a visible tab as a fallback. A workspace reset or Crew
termination interrupts the work. Monitor takeover pauses the worker. Tab cleanup also runs on request cancellation.

Use a dedicated local test app disconnected from production. Browser storage
is isolated. The app's database, backend, subrequests and WebSockets may still
reach other services. Only use approved synthetic fixtures. The optional
`routes` field follows the GET fixture rules in ADR-056.

### Watch QA on desktop

Set the optional top-level `mode` when calling `preview_qa`.

| Mode | Behavior |
| --- | --- |
| `auto` (default) | Show a single case while its workspace is open. Batches and standalone Chrome run in the background. |
| `visible` | Use the native tab in the active workspace and a floating monitor elsewhere. Requires the Electron host. |
| `headless` | Never display the monitor. Use for unattended Captain jobs. |

[ADR-061](ADR-061-native-qa-tab.md) embeds the isolated Chromium view directly in the active desktop workspace. The floating monitor reads JPEG frames from the isolated CDP target and draws a virtual
pointer for mouse and touch actions. It never moves the system pointer.
Changing workspace or collapsing the monitor stops live frame polling without
reloading the target. Choose **Tiếp quản** to pause at a step boundary
and show the same page with its temporary network overrides. Choose
**Trả quyền cho Crew** to resume. See [ADR-059](ADR-059-native-preview-controls.md)
for timing and baseline rules.

### Example

Pass this plan to `preview_qa` after starting the synthetic app.

```json
{
  "cases": [{
    "name": "Dismiss Layers and restore focus",
    "url": "http://127.0.0.1:5180/chart",
    "width": 320,
    "height": 568,
    "mobile": true,
    "steps": [
      {"action": "click", "target": "#layers"},
      {"action": "wait_for", "target": "dialog[open]", "condition": "visible"},
      {"action": "press_key", "key": "Escape"},
      {"action": "wait_for", "target": "dialog[open]", "condition": "hidden"},
      {"action": "wait_for", "target": "#layers", "condition": "focused"}
    ]
  }]
}
```

A request runs one to three cases sequentially with up to 20 steps and 25
seconds per case. Each must end with a check. The worker reports completed
checks, the first failed step, console and network error counts, mock hits
when configured and a PNG path when capture succeeds. Inspect the PNG before
drawing visual conclusions. A failed check or browser error fails the case.
Missing inputs, an unused set of fixtures or missing browser access can block it.

### Optional review

Leave `review_goal` unset by default. When the owner authorizes a separate model
review, supply a short non-sensitive goal. The workspace executor must use
HiveRouter and have a reviewer combo configured. The reviewer receives the goal
and a compact list of measured outcomes. It has no browser controls and cannot
change results. Screenshots, DOM content, typed values, selectors, raw logs and
local paths stay out of that request.

## Consequences

The worker supports scripted checks. Crew still plans interactions, reads the
PNGs and investigates failures. For exploratory testing, signed-in pages and
interactive Workbench tabs, use the individual Preview tools. No additional
browser automation dependency is required.
