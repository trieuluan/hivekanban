# ADR-142 — Install dependencies from the plugin preview

Status — Accepted, 2026-12-22. Extends [ADR-140](ADR-140-plugin-dependencies.md).

## Decision

Keep the existing `hiveDependencies` format and registry. The preview and installed plugin view share one dependency panel. Only missing requirements block installation. You can add optional providers later. If you leave the role selector unchanged, the manifest retains its role defaults.

Install each skill or MCP provider through the existing plugin dialogue. You review the source, permissions and any secrets separately. The parent preview checks availability again when you return. Removing a consumer never removes a provider or a system tool. Required references still protect the provider. Optional references can become unavailable.

For system tools, the server maps known names to fixed commands for Homebrew, WinGet or APT with Polkit. It groups FFmpeg and ffprobe into one installation. If the manager is unavailable, the tool lacks a recipe or the installed version is incompatible, you must resolve that item manually.

The preview requests a plan from `POST /api/plugins/dependencies/plan`. After confirmation, `POST /api/plugins/dependencies/install` checks availability again under a process-wide lock. The server compares the reviewed commands with its own plan and executes only the latter, without a shell. The response streams command and exit events, excluding raw output that might contain credentials. A final probe checks availability. Cancellation requests termination and stops pending steps. It cannot roll back completed package operations or guarantee termination of a detached installer.

## Verification

With a separate checkout of the plugin repository and Node.js 22+, FFmpeg and ffprobe on your PATH, run the optional integration test against a temporary registry.

```sh
HIVEDECK_PLUGINS_DIR=/path/to/hivedeck-plugins cargo test -p executors --lib real_video_and_tts -- --ignored
```
