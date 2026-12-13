# ADR-063 — Native image inputs for headless agents

**Status** Accepted

**Date** 2026-12-13

## Context

A Markdown attachment link depends on a file-reading tool and the agent's working directory. We want a vision-capable model to receive the pixels with the user's turn. Chat history and the queue must retain the original message for retries and display.

## Decision

Resolve image links in the current request before adding memory, skills and other instructions. Match workspace upload records by their exact Markdown path or attachment API URL. Read the associated cached file. Never fetch remote URLs or resolve arbitrary paths supplied in the message. Leave unrecognised and unavailable references in the text. Slash commands, terminal sessions and other text adapters retain their previous behaviour.

The local deployment prepares an ephemeral `AgentInput`. Its images travel in memory alongside the text through `ExecutionEnv` or a live steer command. A numbered placeholder preserves ordering and repeated references. The adapter combines the prepared images with the final prompt. Neither process environment variables nor stored executor actions contain encoded images.

- Codex sends `LocalImage` on turn start and steer. The app-server client owns the temporary files for the session.
- Claude Code writes image blocks to the JSON stream on stdin. Its text-only message format remains unchanged. The shared log sink redacts echoed image sources.
- Antigravity 1.5.30 accepts only text blocks in [headless mode](https://antigravity.google/docs/cli/headless/). It reads staged workspace files with a tool. Other text-only clients retain their links.

## Consequences

Keep new originals intact. A separate copy has a maximum long edge of 1,568 pixels. Decode up to eight distinct uploads per turn, with a 20 MiB source limit, a 3 MiB per-image encoded limit and a 12 MiB combined limit before base64. Process at most two turns concurrently. PNG, JPEG, WebP and GIF inputs produce still images. Excess references remain available as text. Older uploads previously reduced in place cannot regain their original resolution.

Provider support varies by route. We do not retry a rejected turn automatically because the provider may already have processed it. Use the opt-in tests in `crates/executors/tests/native_vision.rs` to check a route with synthetic images. They consume provider quota.
