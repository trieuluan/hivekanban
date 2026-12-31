# ADR 173 — Run signed-in browser tasks in per-execution Chrome tab groups

Status — Accepted

Date — 2026-12-31

## Context

An isolated browser has its own cookies. For a requested task that depends on the owner's Chrome profile, Captain and Crew need to use signed-in pages concurrently while the owner keeps using their current tab. Native window control cannot distinguish two agents' tabs in the same Chrome window.

## Decision

Expose `chrome_tabs` through the existing execution-scoped desktop MCP endpoint. The backend supplies the execution, role and workspace. Electron starts a loopback listener during pairing and restores the saved port on startup. It checks the extension origin and uses mutual HMAC authentication. The initial code expires after two minutes or the first successful pairing. The peers derive a separate persistent key during enrollment. Electron encrypts the pairing with safeStorage and Chrome keeps it in extension-local storage restricted to trusted extension contexts. One profile connects at a time. Explicit unpairing invalidates the pairing. If the port is occupied, the desktop retries without stopping other processes.

The Manifest V3 worker opens inactive tabs and groups them by execution. A group is a visual aid. Access checks use the execution, opaque handle, tab, window, group, active state and the exact origin requested on open. The manifest requests HTTP and HTTPS access at installation. All eligible agents in the paired desktop can open signed-in pages without per-site approval, subject to Chrome's site access restrictions. A page read returns bounded text, links and single-use element references. Interactions use the top document or an explicitly referenced same-origin child frame. The tool accepts no scripts, cookie values or arbitrary Chrome tab IDs.

Selecting an agent tab pauses it until explicit resume. Taking over releases it. Normal execution completion closes eligible background tabs and leaves kept or paused tabs open. The worker keeps tab ownership in session storage and reconciles live executions on reconnect. Interrupted actions are never replayed. Pairing survives browser and desktop restarts. Existing tabs from a previous browser session remain outside agent control.

The worker asks for single-use confirmation for unlabeled or potentially sensitive activations detected by English and Vietnamese text. It checks the tab, document, element and label again before dispatch. This heuristic cannot reliably predict a site's behavior. Only pair a trusted desktop and profile.

## Background interaction in 0.3.0

Use `read` to discover elements, frames, scrollable regions and viewport metrics. Continue long reads with `offset` from `nextOffset` and `start` from `nextStart`. Use `scroll` with no element for the page or a fresh region element for a nested list. After reaching the bottom, wait for expected text or read again before deciding that the list has ended. The page may still be adding rows.

Chrome can defer scroll events and intersection observers while a tab is hidden. A moved scroll requests one rendered pixel and discards it. A screenshot returns a bounded JPEG of the viewport, which can include embedded content. Both operations use the manifest's debugger permission. Only a fixed `Page.captureScreenshot` call is available through the bridge. Check the owning run, background tab, origin and document before and after capture, then detach. Never fall back to capturing the active window. If the debugger is busy, a scroll may return `rendered: false`.

Control mode supports DOM keyboard events, normal text inputs, tabs, checkboxes, select options, hover and HTML drag events. A site may require trusted physical input, CSS-only hover or a custom pointer gesture. Agents must verify the result before acting again. Page history is limited to same-origin entries. Cross-origin frames, raw JavaScript, arbitrary debugger commands, OS shortcuts and password fields are outside the tool.

## Consequences

All tabs in a profile share site state. Signing out or modifying account data can affect other tabs. Only approve trusted sites and tasks. Page text and links can contain private data and reach the model. A site's own redirects, dialogs, media or changes to shared state may still affect the owner. Use an isolated browser for ordinary tests. Native Computer Use retains its own separate permissions.

## Try it locally

1. Use the matching HiveKanban desktop build on macOS 14 or later. Choose **HiveKanban → Show HiveDeck Companion Folder…**.
2. In Chrome 120 or later, open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select the folder containing manifest.json. Pin HiveDeck Companion.
3. Choose **HiveKanban → Pair HiveDeck Companion…**. Paste the code into the extension and select **Kết nối**. Keep the code private. The app clears its copy from the clipboard after two minutes if unchanged.
4. Ask a new eligible execution to use `chrome_tabs` for a specific site. Ordinary reads and interactions run in background tabs. Use the popup to pause, keep or take over a tab, and to review flagged actions. Chrome may ask for broad access when installing or updating the extension.
5. To end the pairing, choose **Disconnect HiveDeck Companion** in the desktop menu. To keep all tabs, disconnect in the popup first.

## Verification

Build the test executable with `cargo test -p server --lib --no-run`. From the repository root run `node scripts/browser/companion-test.mjs <path-to-test-executable>`. Set `CHROME_PATH` for a different Chrome binary with CDP extension loading support. The test creates three execution bindings in memory, uses production desktop host code, and opens a disposable headless profile. It loads an unchanged extension copy and restarts Chrome, the desktop host and MCP fixture. The test substitutes a temporary vault for the macOS keychain. It checks automatic reconnection, two hostnames, per-execution access, confirmation, tab cleanup and credential removal.

Version 0.3.0 tests use real React controls and separate fixture colors to verify the identity of each background JPEG. They also check scroll listeners, intersection observers, history, iframe scope, user takeover and simultaneous operation.
