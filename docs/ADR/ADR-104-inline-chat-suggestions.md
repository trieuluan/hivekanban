# ADR-104 Inline chat suggestions

Status — Accepted

Date — 2026-12-16

## Context

Captain and Crew share a Lexical composer. Completions should stay out of drafts,
clipboard text and outgoing messages until explicitly accepted. Unsent text
requires a separate choice before it can go to a model.

## Decision

Both options default to off. With suggestions enabled, the editor matches
recent user messages in the current session after a short pause. It displays
a suffix through CSS on the last text node. Tab inserts the suffix, Right
inserts one word and Escape dismisses it. Existing send shortcuts still apply.
Only plain, single-line drafts at the end of a paragraph qualify. Composition
and typeahead take priority.

An independent opt-in allows a local miss to call the configured HiveRouter
Fast model. The request can include the draft, workspace label, role and
short excerpts of recent messages. The server checks both options and the
Fast mapping. It bounds time, response size and concurrent requests, without
creating a chat execution. Session-local caching and cancellation reduce
repeated calls.

## Consequences

Local matches depend on session history. Model suggestions can incur provider
charges and expose draft content to that provider. Input filters are best
effort. Cancellation prevents stale suggestions from appearing but cannot
recall a request already delivered to a provider.

## Extension for next messages and selectable providers

The empty editor and inline completion have independent switches. The empty
editor can display a complete follow-up after an idle assistant turn. The
local heuristic looks for the user's follow-up to a similar reply in the
current session. It falls back to a short question. No learned profile is
written to disk.

One provider selection applies to both modes. Existing Fast opt-ins migrate
to HiveRouter. Local remains the default. Compatible HTTP endpoints receive
only bounded completion requests. API keys are stored as a separate local
file bound to the exact endpoint, outside the general settings response.
CLI completions run one at a time with a cooldown, a temporary working
directory and tool restrictions. CLI startup and provider-side costs vary.
No mode sends the suggested message or authorizes an action.

## Dedicated Chat settings, diagnostics, and Lexical refinements

- Message send shortcuts and suggestion preferences live in their own `chat` Settings section (`Chat & Suggestions`), paired with a compact `ChatSuggestionQuickToggle` popover on both `SessionChatBox` and `CreateChatBox` composers. `CreateChatBoxContainer` also mounts inline `ChatSuggestionPlugin`.
- Added write-only credential inspection (`GET /api/chat-suggestions/key-status`, never returning the stored key) and provider diagnostics (`POST /api/chat-suggestions/test`), along with a shared `reqwest::Client`, standard user `PATH` binary resolution for CLI providers, and `<think>` block sanitization.
- Assistant reply context extraction (`extractAssistantExcerpt`) strips Markdown fences/backticks/links instead of filtering assistant turns through user-draft `eligible()`, avoiding false drops on coding replies. Multi-pane focus checks gate remote empty-editor requests on active editor focus, `$draft()` permits trailing unformatted `TextNode` completions after inline `MentionPillNode`s, and `MarkdownSyncPlugin` debounces large drafts (`> 1500` chars) with immediate `focusout`/submit flushes.

## Adaptive next-message drafts (2026-12-17)

Captain and Crew use a native prediction or the selected model for the next
owner message. A local-only selection never starts a provider request. The
composer compares drafts with recent owner turns and agent lines. The model
receives aggregate length, phrasing and multi-step preferences from up to six
eligible messages. These preferences confer no authorization.

The current session supplies up to ten recent exchanges within the last 80
entries for reconstructing a decision section. A live decision takes priority.
After a review closes, independent proposals can survive with bounded, sanitized
updates. Newer sections supersede older ones. This is best-effort context,
not durable task state. No extra summarization call or persistent history is
needed. Unchanged reports share the existing prediction cache.

HTTP next-message requests allow up to 256 output tokens. Inline suffixes
keep their short budgets. A 4 KiB guard bounds next-message drafts. The preview
shows up to three lines. Tab inserts the full editable draft without sending.

## Inline continuation (2026-12-17)

Both composers reuse a matching prediction as you type. The editor preserves
your casing and compares Vietnamese text in NFC form. The preview spans at
most three lines. Tab accepts the entire remaining suffix.

After a pause, a divergent draft can request a fresh suffix if inline
suggestions are enabled. The client checks the whole draft for sensitive
content before selecting a UTF-8 tail of at most 1,600 bytes. It sends a short
conversation excerpt, pending choices and owner preferences when available.
HTTP output budgets are 64 tokens by default and 128 for more detail. The
previous 96, 160 and 384 character cutoffs no longer apply to inline drafts.

## Live review context (2026-12-17)

Captain matches report items against up to eight live attention cards in
priority order. Crew stays linked to its workspace issue. Both use Markdown
structure and card references so changing the language of a section heading
preserves the choices. The model interprets the sanitized evidence. Local
checks still enforce privacy, scope and approval constraints.

The editor exposes a transient `data-chat-suggestion-status` for diagnostics.
Its values describe the request state or skip reason and contain no chat text.

## Follow-up context across sends (2026-12-17)

The suggestion service decodes escaped underscores inside identifiers and
simple inline code spans before checking draft eligibility. The editor and
stored transcript retain the original Markdown. Captain resolves explicit
card references and unique labels from live titles across up to three recent
exchanges. Crew uses the linked issue. A filtered owner message can contribute
a sanitized assistant answer only when the topic is established.

The pending-choice cache includes the latest human exchange. Repeated
automatic updates can reuse a prediction while a new reply can advance the
same unresolved decision. No additional model call is needed to resolve scope.
