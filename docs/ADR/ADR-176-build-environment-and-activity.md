# ADR 176 — Preserve project build settings and show live work on cards

Status — Accepted

Date — 2027-01-01

## Context

The Electron dev launcher loads the app's local build flags before starting
Cargo. An empty compiler wrapper used to build the server can accidentally
disable a project's wrapper. Conversely, injecting a discovered sccache
binary can override a project's own toolchain. Elapsed time on the board
alone cannot tell you whether a test or a model request is still in progress.

## Decision

- Save the caller's values for the supported Cargo, Rust and sccache build
  variables that the dev launcher changes. Restore them once in the debug
  server before starting threads. Preserve absent, empty and custom values.
- For macOS Electron dev launches with a compiler wrapper, set
  `CARGO_CACHE_RUSTC_INFO=0` for both the Cargo probe and the backend build.
  Cargo can replay a failed `rustc -vV` from `.rustc_info.json` after the
  compiler has recovered. Keep the compilation cache and restore the
  caller's metadata setting before starting agents.
- Leave compiler selection and output directories to each project, the
  inherited environment and executor profiles. Avoid sharing a writable
  target directory across worktrees by default.
- Extend the board's existing five-second telemetry poll. Track active tools
  by normalized entry index and primary model requests by request ID. Show
  the highest-priority tool and the oldest active request independently.
  The request clock includes both waiting and receiving the response.
- Send fixed labels, timestamps and environment hints. Keep command strings,
  output, environment values and paths out of these fields. Do not probe
  project tools, scan directories or run cache daemons to populate the UI.

## Consequences

Projects that relied on implicit sccache discovery must configure it in Cargo,
their shell or their executor profile. Nested scripts can change settings.
The card cannot establish cache hits from launch settings. It can miss short
operations between polls, and compound commands have approximate labels.
Requests bypassing the proxy have no model clock. The first nonempty response
chunk may be a keepalive. It does not measure time to the first generated token.
