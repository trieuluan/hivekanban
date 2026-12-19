# ADR-120 — Launch HiveWorld as a companion

**Status** Accepted for local trials

**Date** 2026-12-19

## Context

ADR-119 moved Orbit sources into HiveWorld. Classic still installed the game archive.
The companion needs to preserve the existing workspace controls, permission checks and session behaviour.

## Decision

Keep the launcher at `/operations/orbit` with the optional project ID and demo flag. Classic has no runtime dependency on the game package.
The companion release build supplies the compiled game to Vite through `HIVEWORLD_ENTRY`. The build shares one copy of the React providers, router, query client and trusted widgets with the host adapter.
HiveWorld builds and retains its own web assets and Electron entry. A compatible HiveDeck checkout is a build dependency for the live release.

HiveDeck Desktop can open one secondary window, using `HIVEWORLD_DIR` or the local development release.
The standalone command connects to an existing loopback backend. Neither mode starts another backend, desktop notification listener or CDP host for the game.
The dedicated Electron session resolves static renderer files from the local release. The existing HTTP and WebSocket routes own live data.
Treat the release folder as executable code. The manifest checks compatibility, not publisher identity.

## Consequences

Closing the game leaves HiveDeck running. Quitting the owner of an embedded backend stops that backend.
Classic project links return to the original window in paired mode. Standalone navigation uses the included host shell.
The launch filter `HIVEWORLD_PROJECTS` accepts a comma-separated list of project IDs and the literal `galaxy`. It only controls the launcher. HiveDeck owns permissions.
For rollback, restart with `HIVEWORLD_DIR` pointing to a previous trusted release.
To restore embedded Orbit, use the paired checkout at 0a58855e and its frozen lockfile. No database migration is involved.
Keep the change on a trial branch until the end-to-end acceptance matrix has been verified.
