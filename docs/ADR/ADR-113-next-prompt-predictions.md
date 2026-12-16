# ADR-113 Next prompt suggestions for Captain and Crew

Accepted on 2026-12-17. Extends ADR-104.

## Context

A response can include a prediction from the executor. A card can also change
after the response. Reusing an old attention summary or querying another
provider on every editor mount wastes tokens and can suggest obsolete work.

## Decision

Use the live attention groups for the Captain's project or the Crew's linked
issue. A native prediction must identify the priority card when one exists.
Otherwise use the local card prompt. Without a pending card, prefer a valid
native prediction, then a repeated owner follow-up for the same stage.
Require a remaining action for generic fallback. Accepting inserts a draft.
Only a successful send consumes the turn.

Request native predictions on standard interactive user turns through the
headless Claude Code executor when next prompts use Claude with its default
model. Associate the event with the final response of a successful turn.
Avoid a second default Claude invocation when it returns no prediction.

Store up to three allowlisted phrase IDs or empty markers per stage locally.
Scope them by Captain workspace or Crew project, falling back to the Crew
workspace. Require the latest ID to appear at least twice. Skip learning on
automatic ticks and pending card decisions.

Keep up to 32 next-prompt results in renderer memory for reuse within ten
minutes across remounts. Separate sessions, turns, roles and model settings.
Keep draft completion caches private to the editor. Local-first mode skips
the model whenever a local candidate fits.

## Consequences

No database changes are required. Unknown expressions do not become persistent
templates. Other executors can use the same card and local context even when
they emit no native prediction. Provider calls can incur usage charges.
