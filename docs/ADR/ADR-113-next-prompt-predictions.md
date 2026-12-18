# ADR-113 Next prompt suggestions for Captain and Crew

Accepted on 2026-12-17. Extends ADR-104.

## Context

A response can include a prediction from the executor. A card can also change
after the response. Reusing an old attention summary or querying another
provider on every editor mount wastes tokens and can suggest obsolete work.

## Decision

Use an eligible executor prediction first. Otherwise ask the configured
provider for a single draft. The legacy local provider allows native output
only and makes no additional requests. Ignore the legacy ordering preference.
Leave the editor blank on failure, duplicates, unsafe output or no useful
next step. Typed completions also require a provider. Tab inserts text and
the owner controls sending.

Build context from at most three short human exchanges, the linked card,
related IDs and a matching owner intent. Store only allowlisted intent
identifiers per stage and scope. Never render saved phrases. A long Crew
launch prompt can be omitted while retaining its filtered conclusion.
Exclude tool calls, fenced code, secrets and automated prompts. Include
bounded decision details from automatic reports for a matching pending
card. Reuse a decision on unchanged ticks. Routine ticks alone do not
trigger inference. Keep ordinary slash pairs in prose and exclude path-shaped
values. Check direct instructions separately from references to actions in
review questions. Drop older exchanges first to stay within 5000 bytes.

Debounce visible editors and prefer the configured HiveRouter Fast role
when the router has no explicit model. Share in-flight requests and up to
32 results for ten minutes across remounts, keyed by session, role,
turn or decision, card and provider settings. A rejected, nonempty card draft
can trigger one shared compact retry with the latest exchange. Never include
the rejected output. Skip retries for hidden or detached editors, CLI providers,
private output, network errors, empty responses and inline completion. Keep typed drafts private
to each editor. Show pending text separately after 180 ms.

## Consequences

No database changes are required. Short chat excerpts can reach the selected
provider and incur usage charges. Native-only users may see no suggestion.

## Follow-up continuity and optimistic display

A status tick for the same live card can reuse the latest human turn and
its prediction. A scoped reply can omit the card ID. Continue checking
explicit IDs, owner permissions and duplicate replies. Cache rejected
drafts for 30 seconds and usable drafts for ten minutes. Expiry alone
does not schedule inference.

Show direct follow-ups in the current session outside the virtualized
history while awaiting the owner echo. Reconcile with the new owner row
or acknowledged execution process and discard on send failure or session
reset. Only confirmed history feeds predictions. Queued items retain
their own UI.

## Card activity and handoffs

Before offering a next message, match the Captain turn or linked Crew issue
against the existing plan snapshot, workspace stream and available board
statuses. A successful dispatch can precede a board update. Suppress drafts
during that gap, while work is active or scheduled, and for closed cards.
Keep explicit approvals and other cards with pending decisions reachable.
A card ID in inline code can suppress a draft but cannot establish permission.

Keep this index in the editor. Only the selected card's execution or plan
revision affects the prediction cache key. Clearing eligibility detaches
the editor from pending results and clears the visible draft. Typed
completion remains independent. No additional polling is required.
