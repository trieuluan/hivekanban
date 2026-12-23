# macOS background interaction probe

Phase 1 is an opt-in experiment in the HiveKanban repository. It exposes no
server routes, MCP tools or desktop permissions to agents. It needs a logged-in
macOS 14+ GUI session, Accessibility and Screen Recording permission for the
launching process. Use a disposable session. Opening an application can activate
it even if later actions run in the background.

The Swift probe binds one PID to one non-minimized window. It samples just that
window through ScreenCaptureKit and drops frames in memory. It uses AXPress,
AXValue and AXScrollToVisible or a vertical scroll bar. It never synthesizes
global mouse or key events. It checks the resulting accessibility values and
positions. An AX success code alone is insufficient. A timeout leaves the
result unknown, so inspect state before retrying. No requests are submitted.

The probe watches app activation and samples front PID, foreground AX window,
pointer coordinates and key-down count. Keep the mouse and keyboard idle for
this measurement. A change aborts the trial. This detects interference after it
occurs and cannot prove that a short transition between samples never occurred.
The foreground Chrome window did not expose a focused child control. These
tests do not establish isolation during simultaneous human input.

## Reproduction from the worktree root

Use a dedicated scratch directory. Install the workspace dependencies using the
normal worktree setup. The Rust fixture is a separate macOS-only Cargo workspace.

```sh
scratch="$(mktemp -d)"
sources="$PWD/scripts/computer-use"
swiftc -parse-as-library "$sources/Probe.swift" -o "$scratch/probe"
swiftc "$sources/Native.swift" -o "$scratch/HiveNative"
cargo build --locked --target-dir "$scratch/target" --manifest-path "$sources/tauri/Cargo.toml"
"$scratch/HiveNative" & native=$!
PROBE_PROFILE="$scratch/profile" packages/desktop-electron/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron "$sources/electron.cjs" & electron=$!
"$scratch/target/debug/hive-ax-tauri" & tauri=$!
```

Wait for the windows to load, then put a different application in front. Run
twice to test both scroll directions. Electron prints the checkbox state,
input length and scroll offset from the DOM.

```sh
"$scratch/probe" "$native" native
"$scratch/probe" "$electron" electron
"$scratch/probe" "$tauri" tauri
```

Use a separate signed-out Linear session at the English email login screen.
Pass its PID with the mode `linear`. The probe opens the form if needed and
uses only a reserved .invalid address in the empty field. If interrupted,
inspect the field before using `linear clear`, which only clears that exact
sample. For TextEdit open a disposable long document named hive-scroll.txt
as its only window and pass its PID with `textedit scroll`. The optional last
argument selects one action (click, text, clear, scroll). Exit 1 indicates a
guard or environment failure and exit 2 indicates an unverified action.

Quit only the fixtures you started, close the disposable documents and remove
the scratch directory. macOS may also create per-app caches outside it.

## Findings

- AppKit, Electron 35.7.5 and Tauri 2.12.7 fixtures each completed two
  consecutive checkbox, write, clear and scroll cycles with Chrome in front.
  TextEdit scrolled a read-only file in both directions.
- The initial Tauri show call brought the window forward. The fixture now
  orders it behind other windows. WKWebView needed a press on the input before
  writing. One early native attempt stopped on a focus change of unknown origin.
- Electron with default background throttling returned stale values. The
  controlled fixture disables throttling. Third-party apps may behave differently.
- Linear 1.32.10 opened its email form. Re-selecting the field once after a
  delayed read helped verify writes and clears without resubmitting them.
  The login screen had no ticket list to test scrolling.

Keep background capability gated by observed app and action support. No
coordinate fallback, arbitrary keyboard shortcuts, minimized windows, ticket
access, parallel control or live preview were validated here.
