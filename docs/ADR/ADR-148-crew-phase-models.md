# ADR-148 — Crew models by Captain phase

Status: Accepted
Date: 2026-12-24

## Context

ADR-028 selected reviewer for manual reviews. A Captain follow-up kept the
coder role even when Captain switched CLI to assess the same evidence.
Native installations also need phase selection without extra profiles.

## Decision

Extend the existing Captain policy from ADR-067 and ADR-069. Store optional
model choices by phase, executor and transport. Auto leaves the choice
unset. Remember inactive choices when changing executor or bypass settings.
A phase with automatic executor selection uses automatic model selection.

Captain sends the phase with kickoff and follow-ups. The queue carries it
in the execution config. A live agent can take ordinary steering, but a
different phase waits for a separate turn. Keep the original behavior for
requests without a phase. Resolve the model on the launch copy, after plan
and permission checks. Explicit run selection precedes phase selection,
then the profile and existing role or CLI defaults. Plan permissions take
precedence. Native runs never receive a router override from the phase.

Use review for assessment of existing evidence, QA for collecting evidence,
and implementation for changes. Manual review keeps ReviewRequest and its
CLI-specific review protocol. Captain assessments retain prompt and image
delivery. Both use the reviewer role and exclude automatic commit and repair.
Verification, plan approvals, owner decisions and review receipts still apply.

## Consequences

A model selection cannot guarantee independent review. A combo may fall
back to the original model. Process details and get_execution expose observed
models, preferring proxy observations over CLI labels. Existing profiles that
pin a combo still need a valid native model when used directly. No database
migration or change to HiveRouter is required.
