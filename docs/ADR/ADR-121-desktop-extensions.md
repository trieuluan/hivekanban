# ADR-121 — Manage HiveWorld as an optional desktop extension

**Status** Accepted for local trials

**Date** 2026-12-19

## Context

ADR-120 separated the game from Classic. A permanent Orbit shortcut still suggests that the companion is available on every installation.

## Decision

Classic on Electron manages a local HiveWorld installation per desktop profile. Open Settings → Desktop Extensions to install and enable HiveWorld. Select a local release folder or use HIVEWORLD_DIR (default ~/Development/hiveworld/release). The manager copies the release into the profile and atomically switches the active version. Updates preserve the enabled state and retain one previous release for rollback.

The main process checks the caller and enforces activation before launching the companion. It verifies the package against the pinned release digest or an Ed25519 publisher key configured through HIVEWORLD_PUBLIC_KEY (path to a public key file). Publishers sign the ASCII hexadecimal output of releaseDigest in packages/desktop-electron/src/extensions.ts and place the raw signature in hiveworld.sig at the release root. The digest excludes that signature file.

## Consequences

Orbit appears only for an enabled installation. Close the companion before changing it to protect unsaved work. Disabling retains the files. Removing deletes the managed copies without changing the standalone release, project database or workspaces. This version requires local distribution and does not download extensions.

Run node --test tests/companion.mjs tests/extensions.mjs from packages/desktop-electron for package checks. Use an isolated Electron profile for tests/extensions-smoke.cjs because the test installs and removes HiveWorld.
