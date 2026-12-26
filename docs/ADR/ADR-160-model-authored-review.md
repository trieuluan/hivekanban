# ADR-160 Model-authored review skills

**Status** Accepted

**Date** 2026-12-27

## Context

ADR-159 chooses one of six complete instructions. Different rejected trials
can call for different sequences of observations and decisions. A model can
compose those steps, but its narrative can be inaccurate or unsafe to execute.

## Decision

New Full-auto grants can enable model review. The checkbox defaults to on
and changes invalidate the pending consent. Existing grants and API requests
without `model_review` retain the previous local behavior. Use the configured
model through Ollama or HiveRouter chat completions, including for Codex CLI
replay. A Responses-only model needs chat support for this option.

Send the trusted rejected guidance, normalized counters, verification
outcomes and computed totals. Exclude task names, file paths, source, logs,
test text, earlier model narratives and credentials from the analysis input.
Summaries from the model are hypotheses for display only. The evaluator
counts wins and applies the promotion thresholds independently.

The model writes two to six ordered steps. Each combines a condition,
a review action, a focus and a bound of two to eight. Validate all fields
locally, reject unknown fields and duplicates and render the steps into
project guidance with a mandatory verification reminder. Re-render and
compare the exact plan before automatic replay and activation. Only the
original generated skill or pinned overlay target is eligible. The process
does not authorize shell commands or a system prompt.

Allow at most one authoring request per project per rolling 24 hours,
in addition to the existing five replay pairs. Require an available pair
before making a new request. Claim the parent and budget in one SQLite
statement and release the transaction before network access. Track the model,
status, rationale, plan and usage separately. A revoked grant cancels outstanding
drafts. A failed, interrupted or malformed response stops that proposal without
an automatic fallback. A ready plan can resume after restart under the same
grant. Continue to enforce the two-revision cap and owner rejection.

For model-authored revisions, exclude issues and result commits used by
other budgeted proposals in the project. Local preflight skips do not consume
a pair. Do not transfer votes between changes. Require fresh verification
under ADR-157 and ADR-158, and retain exposure-based rollback.

## Consequences

The owner sees the hypothesis, measured diagnosis, old and new guidance,
and review usage in HiveMind. If cache information is absent the quoted cost
may be unavailable. A small project can wait for more eligible historical or
future cards. The explicit local option works without an authoring request.
