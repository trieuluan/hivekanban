# ADR-051: Unified Captain & Crew Tool Permissions Across All CLIs

**Status** Superseded by ADR-134
**Date**: 2026-12-09  
**Relates to**: ADR-030 (in-repo captain), ADR-031 (backend-driven loop), ADR-033 (headless Claude captain), ADR-038 (per-CLI extension controls)

## Context

Previously, only headless Claude Code Captain (`ADR-033`) enforced a tool allowlist (`--allowedTools=mcp__hivekanban,Read,Glob,Grep`). That caused two inconsistencies:

1. Claude Captain was blocked from built-in `WebFetch` and `WebSearch` (`System: permission_denied`), preventing it from reading GitHub URLs or docs shared in chat without delegating to Crew.
2. Non-Claude Captain CLIs (`Codex`, `Opencode`, `OpencodeHeaded`, `MimoCode`, `Gemini`, `QwenCode`, `Copilot`, `Droid`) inherited Crew-like `Auto` / `--yolo` / `DangerFullAccess` defaults without uniform read-only + web-only guardrails.

Meanwhile, Crew agents run in isolated git worktrees and require full `Auto` permissions in the Execute phase (with `Plan` gating before code edits when `plan_first: true`, plus owner diff/merge review afterwards).

## Decision

Propagate `ExecutionEnv::is_captain` from `WorkspaceKind::Orchestrator` in `crates/local-deployment/src/container.rs` and enforce a uniform permission boundary across all 10 Captain-capable CLIs:

- **Captain (`env.is_captain == true`)**:
  - **Pre-approved (no approval prompts):** `hivekanban` MCP tools, Captain-scoped MCP servers, codebase read/search tools, and Web search/fetch tools (`WebFetch`, `WebSearch`, `FetchUrl`, `web_search`).
  - **Hard-blocked:** File edits/writes/patches and shell execution:
    - **Claude Code (headless & headed):** `CAPTAIN_ALLOWED_TOOLS` includes `WebFetch,WebSearch,NotebookRead,TodoWrite,Skill,ToolSearch`; `CAPTAIN_DISALLOWED_TOOLS` blocks `Bash,Edit,Write,MultiEdit,NotebookEdit` (including headed tmux launch & resume).
    - **Codex:** `V2SandboxMode::ReadOnly`, `V2AskForApproval::Never`, `include_apply_patch_tool = false`, `web_search = "live"`, and `AppServerClient` declines any `FileChangeRequestApproval` / `CommandExecutionRequestApproval`.
    - **OpenCode (headless & headed) & MimoCode:** `OPENCODE_PERMISSION` / `MIMOCODE_PERMISSION` set to `CAPTAIN_OPENCODE_PERMISSION` (allows `read`, `glob`, `grep`, `list`, `codesearch`, `webfetch`, `websearch`, `question`, `todowrite`, `todoread`, `external_directory`; denies `edit`, `bash`, `doom_loop`), backed by `sdk.rs` permission rejection when `captain_read_only` is active.
    - **ACP CLIs (`Gemini`, `QwenCode`, `Copilot`):** `AcpClient` with `captain_read_only = true` auto-approves `Read`, `Search`, `Fetch`, `Think`, and `Other` (MCP) tools while denying `Edit`, `Delete`, `Move`, and `Execute`; `Gemini` and `QwenCode` omit `--yolo` for Captain and receive linked repo `--include-directories`; `Copilot` passes `--deny-tool write --deny-tool shell` alongside `--allow-all-tools` and `--add-dir`.
    - **Factory Droid:** passes `--disabled-tools Execute,Edit,MultiEdit,Create,ApplyPatch` while keeping read, web (`WebSearch`, `FetchUrl`), and MCP tools enabled.
- **Crew (`env.is_captain == false`)**:
  - Execute phase retains `Auto` defaults in isolated worktrees.
  - Headed Claude `Plan` mode pre-approves `NotebookRead`, `WebFetch`, and `WebSearch` alongside `Read`, `Glob`, `Grep` and `mcp__*`.

## Consequences

- Every Captain CLI can inspect linked repos and fetch/search web URLs out of the box without pausing for tool approvals, while file mutations and shell execution remain blocked across all CLIs.
- Crew workflows keep zero-friction `Auto` execution in worktrees while `Plan` mode gains non-blocking web lookup.
