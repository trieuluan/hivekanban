# ADR-105 Desktop Preview tab identity

Status — Accepted

Date — 2026-12-16

## Context

A Workbench webview could register after an agent opened a background page.
Registration destroyed that page and subsequent calls could read a different
document. A snapshot without a target could even create a blank browser.

## Decision

Electron serializes normal Preview commands per workspace. An explicit open
reuses a matching Workbench URL without reloading. An existing selection or
the active matching tab resolves duplicates. For another path, agents can
list and select a signed-in tab explicitly. Otherwise open requests a dedicated
managed tab and can run in a background window in the same project partition.
Isolated QA keeps its own session and queue semantics.

A binding records the workspace, project, logical tab, WebContents ID and
last URL in memory. Registration order cannot change it. A replacement view
must match the logical identity and URL. State reports unbound or detached
when no target is available. Open, snapshot and state carry target identity.
A replaced host connection fails pending calls. The client must verify the
target before continuing and must never replay input automatically.

## Consequences

A late Workbench mount leaves a background run intact. Background windows
expire after inactivity. React retains tab metadata across workspace changes,
but destroying a webview can lose in-memory SPA state. Agents must refresh
element references and verify the actual page after remount. Sharing a project
partition does not guarantee authentication. Owner takeover takes precedence.
