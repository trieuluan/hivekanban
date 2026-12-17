# ADR-113 Next prompt suggestions for Captain and Crew

Accepted on 2026-12-17. Extends ADR-104.

## Context

A response can include a prediction from the executor. A card can also change
after the response. Reusing an old attention summary or querying another
provider on every editor mount wastes tokens and can suggest obsolete work.

## Decision

Use the live attention groups for the Captain's project or the Crew's linked
issue. Keep the linked Crew issue or Captain's current request as the primary
card. Treat references from its title and recent exchanges as related cards.
Stop at a different owner topic or an unrelated response heading. Keep
recommendations scoped to their named sections. Use the latest human exchange to distinguish diagnosis, proposal, a plan
with acceptance criteria, changes, and successful verification. A test result
can follow a change in the preceding exchange. Prefer a matching owner habit
and role-specific drafts for delivered plans, changes and verified work.
Keep implementation and publishing drafts local. Preserve scoped read-only
constraints. Prefer relevant native suggestions for other stages and filter
questions already asked.
Require a remaining action for generic fallback. Accepting inserts a draft.
Only a successful send consumes the turn.

Request native predictions on standard interactive user turns through the
headless Claude Code executor when next prompts use Claude with its default
model. Associate the event with the final response of a successful turn.
Avoid a second default Claude invocation when a local prompt fits.
When local options run out, use the configured provider for an actionable
turn. Local-only mode and automatic ticks never request a prediction.
Send at most three short pairs of user and assistant excerpts, in order.
Exclude tool output, fenced code and automatic prompts.

Store up to three allowlisted phrase IDs or empty markers per stage locally.
Scope them by Captain workspace or Crew project, falling back to the Crew
workspace. Require the latest ID to appear at least twice. Skip learning on
automatic ticks. Pending decisions participate in learning and prediction
when the exchange matches the card.

Share in-flight requests and keep up to 32 next-prompt results in renderer memory for reuse within ten
minutes across remounts. Separate sessions, turns, roles and model settings.
Keep draft completion caches private to the editor. Show a pending indicator
outside the draft after 180 ms and clear it on completion or cancellation. Local-first mode skips
the model whenever a local candidate fits.

## Consequences

No database changes are required. Unknown expressions do not become persistent
templates. Other executors can use the same card and local context even when
they emit no native prediction. Provider calls can incur usage charges.
