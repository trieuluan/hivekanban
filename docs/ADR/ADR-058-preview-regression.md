# ADR-058 — Replayable browser QA and visual regression

**Status** Accepted

**Date** 2026-12-13

**Related** [ADR-057](ADR-057-isolated-preview-qa.md)

## Context

A Crew can check the same behavior before and after a code change. Repeating a
plan manually risks changing the test along with the code. A screenshot can
also change even when every functional check passes.

## Decision

Use the existing `preview_qa` MCP tool and a single case with one to three
`viewports`. Each viewport runs in a fresh tab. Multiple viewports count as a
batch for automatic visibility. Set `record` only for synthetic inputs.

```json
{
  "record": true,
  "viewports": [
    {"width": 320, "height": 568, "mobile": true},
    {"width": 768, "height": 1024, "mobile": true},
    {"width": 1440, "height": 900}
  ],
  "cases": [{
    "name": "Dismiss Layers",
    "url": "http://127.0.0.1:5180/chart",
    "steps": [
      {"action": "click", "target": "#layers"},
      {"action": "wait_for", "condition": "visible", "target": "dialog[open]"},
      {"action": "press_key", "key": "Escape"},
      {"action": "wait_for", "condition": "hidden", "target": "dialog[open]"},
      {"action": "wait_for", "condition": "focused", "target": "#layers"}
    ]
  }]
}
```

Keep the returned `recording_id`. The server stores the expanded cases,
including URLs, typed text and fixture bodies, under the local application
asset directory in `preview-qa/<workspace>/<recording_id>/`. Treat that
directory as sensitive. Never record credentials or live data. Recordings
persist until removed. Each passing case contributes one final viewport PNG.

### Replay after a change

Start the same synthetic app at the same URL. In the same workspace, supply the
recording ID as `replay_id`. Replace the example ID with your own.

```json
{
  "replay_id": "394507da-b099-4fb1-aa39-b01a73c86f6e",
  "max_diff_percent": 0.1
}
```

Omit `max_diff_percent` for functional replay only. With a threshold, use the
same browser engine. The server compares decoded RGBA pixels. Any channel
change counts once per pixel. A difference above the percentage limit or a
dimension mismatch fails the comparison. A missing baseline blocks a passing
case. Replaying preserves the original baseline. To accept a new baseline,
inspect the result and make a new recording.

### Inspect results

Open the `preview` URI returned by the tool with `preview_open`. The HTML
artifact lists each viewport, completed steps, diagnostic counts and evidence.
Changed pixels appear in pink. Keep sibling PNGs alongside the report.
The overall result prioritizes FAIL, then BLOCKED, then PASS.

## Consequences

Use stable fixtures and wait for a settled UI. Animations, fonts, live clocks
and dynamic content can affect the exact pixel count. The report captures
the final viewport and a step list. It does not capture video or manual input.
