# ADR-070 Localized decision briefs

**Status** Accepted
**Date** 2026-12-13

## Context

Older findings and exhausted retries can reach the owner without a structured brief. A pending decision must remain locked while the owner reviews the evidence.

## Decision

Use the interface language for each request. In browser mode the UI reports its resolved language for Captain prompts. Prefer a matching Captain brief, then a SQLite entry keyed by issue, finding code and locale with a matching finding version.

When a report requires an owner decision and the interface language is known, the server starts preparation in the background. Activity also requests pending briefs for legacy findings and browser language changes. Either path can send the card ID, filtered card title, evidence and prior brief to the configured FAST route or to the Captain's Claude Code or Codex CLI in an isolated temporary directory. The CLI may use its own authenticated provider and incur usage charges even with routing disabled. Limit inference time and validate structured output before caching. Keep generated text separate from the original finding.

If generation is unavailable, show localized controls and the original evidence. Leave every option unselected. Only the existing owner decision action can grant another attempt.

## Consequences

Preparation may incur provider usage before the dialog opens. The dialog immediately offers local controls and pins the options when editing begins. A later summary becomes available on reopening. Check generated and cached titles against the linked card ID and discard options targeting another card. The brief is advisory and the owner must check its scope against the original evidence.
