# ADR 174 — Versioned browser driver for headless QA

Status — Accepted
Date — 2027-01-01

## Context

A worktree can keep the CDP driver from its branch after the desktop app updates. Other projects may have no driver at all. ADR-037 describes the QA API. ADR-172 scopes the lifetime of each Chrome process to its owner.

## Decision

The backend embeds the four runtime modules from `scripts/browser` and publishes them atomically in `<asset_dir>/runtime/browser/<sha256>/`. The digest covers filenames, byte lengths and contents in manifest order. Each backend holds a shared file lock on its selected version. A separate installer lock serializes publication and collection across backends. Each invocation of `launch()` still has its own supervisor, temporary profile, debugging port and tab. The signed-in extension in ADR-173 remains independent.

Captain and Crew receive file URLs with their execution environment on coding turns outside plan mode. A new script can use `const { launch } = await import(process.env.HIVEKANBAN_BROWSER_DRIVER)`. Close the browser in a finally block. For an old script, run `node --import "$HIVEKANBAN_BROWSER_COMPAT" script.mjs` from the repository root. Only the exact URL of that root's `scripts/browser/cdp.mjs` is redirected for that invocation. Plain Node commands in old worktrees keep their original imports. No files in those branches are rewritten. Running processes keep their loaded modules.

## Operations and consequences

To roll back, set `HIVEKANBAN_BROWSER_VERSION` on the backend to a retained digest from a trusted release and restart that backend. Unset it to use the embedded version again. Keep the current and two most recent alternatives. Collection skips locked versions, detached execution pins and unknown or damaged content. A detached pin survives backend restart until execution cleanup. Never infer termination from time asleep.

The backend verifies read-only files at installation and before dispatch. On mismatch or a missing pin it warns and omits the managed URLs. Normal agent launch remains available. Restore a damaged version from a trusted build while no backend or agent uses it. Read-only flags and digest checks protect against accidental changes. They cannot isolate malicious code with the same OS user privileges. No extra browser permissions or workspace write grants are added.
